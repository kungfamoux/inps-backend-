const axios = require("axios");
const prisma = require("../../lib/prisma");

const AuthRepository = require("../../shared/repositories/AuthRepository");
const StaffRepository = require("../repositories/StaffRepository");
const StaffFinancialRepository = require("../repositories/StaffFinancialRepository");
const generateStaffId = require("../../utils/generateStaffId");
const { sanitizeStaff, sanitizeStaffFinancial } = require("../../utils/sanitizers");
const logger = require("../../utils/logger");
const {
	sendStaffAccountCreationEmail,
	sendPasswordResetEmail,
} = require("../../utils/resend");
const UserManagementService = require("../../shared/services/UserManagementService");

if (!process.env.FIREBASE_API_KEY) {
	throw new Error("FIREBASE_API_KEY is not set in environment variables");
}

const ROLE_CAPS = {
	ADMIN: 10,
	HEAD_TEACHER: 5,
};

const deriveType = (role) => (role === "TEACHER" ? "TEACHING" : "NON_TEACHING");

class AdminStaffService {
	async createStaffAccount(staffData) {
		const {
			firstName,
			lastName,
			middleName,
			email,
			phone,
			role,
			gender,
			dateOfBirth,
			address,
			maritalStatus,
			nationality,
			state,
			lga,
			religion,
			qualifications,
			subjectId,
			yearsOfExperience,
			previousEmployment,
			dateOfEmployment,
			nextOfKinName,
			nextOfKinPhone,
			nextOfKinRelationship,
			nextOfKinAddress,
		} = staffData;

		if (!firstName || !lastName || !email || !phone || !role) {
			throw new Error("Fill all required fields");
		}

		if (ROLE_CAPS[role] !== undefined) {
			const currentCount = await StaffRepository.count({ role });
			if (currentCount >= ROLE_CAPS[role]) {
				const capMessage =
					role === "ADMIN"
						? "Maximum of 10 admin accounts allowed"
						: "Maximum of 5 head teacher accounts allowed";
				logger.warn(
					`Role cap reached for ${role}: ${currentCount}/${ROLE_CAPS[role]}`,
				);
				throw new Error(capMessage);
			}
		}

		logger.info(`Creating staff account for ${email} with role ${role}`);

		let firebaseUser;
		let isLinkedExistingAccount = false;

		// Step 1: Create or link Firebase user
		try {
			firebaseUser = await AuthRepository.createFirebaseUser(email, phone);
			logger.info(`Firebase user created for ${email} — uid: ${firebaseUser.uid}`);
		} catch (error) {
			if (error.code !== "auth/email-already-exists") {
				logger.error(`Firebase creation failed for ${email}: ${error.message}`);
				throw error;
			}

			// Email already exists - check if it's linked to another staff
			const existingUser = await AuthRepository.getFirebaseUserByEmail(email);
			const existingStaff = await StaffRepository.findByFirebaseUid(existingUser.uid);

			if (existingStaff) {
				logger.warn(`Staff creation failed — email already exists: ${email}`);
				throw new Error("A staff account with this email already exists");
			}

			// Link to existing Firebase account (might be a parent account)
			logger.info(`Linking staff to existing Firebase account for ${email}`);
			await AuthRepository.resetPasswordToPhone(existingUser.uid, phone);
			firebaseUser = existingUser;
			isLinkedExistingAccount = true;
		}

		// Step 2: Create staff in database with transaction
		try {
			const staff = await prisma.$transaction(async (tx) => {
				const staffId = await generateStaffId(role, tx);
				logger.info(`Generated staffId: ${staffId}`);
				return StaffRepository.create(
					{
						staffId,
						firebaseUid: firebaseUser.uid,
						firstName,
						lastName,
						middleName: middleName ?? null,
						email,
						phone,
						gender: gender ?? null,
						dateOfBirth: dateOfBirth ? new Date(dateOfBirth) : null,
						address: address ?? null,
						maritalStatus: maritalStatus ?? null,
						nationality: nationality ?? null,
						state: state ?? null,
						lga: lga ?? null,
						religion: religion ?? null,
						qualifications: qualifications ? JSON.stringify(qualifications) : null,
						subjectSpecialization: subjectId ?? null,
						yearsOfExperience: yearsOfExperience ?? null,
						previousEmployment: previousEmployment ? JSON.stringify(previousEmployment) : null,
						dateOfEmployment: dateOfEmployment ? new Date(dateOfEmployment) : null,
						nextOfKinName: nextOfKinName ?? null,
						nextOfKinPhone: nextOfKinPhone ?? null,
						nextOfKinRelationship: nextOfKinRelationship ?? null,
						nextOfKinAddress: nextOfKinAddress ?? null,
						type: deriveType(role),
						role,
						status: "ACTIVE",
					},
					tx,
				);
			});
			logger.info(`Staff account created — staffId: ${staff.staffId}`);

			// Email delivery failure should never undo a successful account creation.
			try {
				await sendStaffAccountCreationEmail({
					to: staff.email,
					staffName: `${staff.firstName} ${staff.lastName}`,
					staffEmail: staff.email,
					phoneNumber: staff.phone,
				});
			} catch (emailError) {
				logger.error(
					`Staff account creation email failed for ${staff.email}: ${emailError.message}`,
				);
			}

			return sanitizeStaff(staff);
		} catch (error) {
			logger.error(`Staff DB creation failed for ${email}: ${error.message}`);

			// Rollback: Delete Firebase user if we created it fresh
			if (!isLinkedExistingAccount) {
				logger.warn(`Rolling back Firebase user uid: ${firebaseUser.uid}`);
				try {
					await AuthRepository.deleteFirebaseUser(firebaseUser.uid);
					logger.info(`Firebase rollback successful for uid: ${firebaseUser.uid}`);
				} catch (rollbackError) {
					logger.error(
						`Firebase rollback failed for uid ${firebaseUser.uid}: ${rollbackError.message}. Manual cleanup required.`,
					);
					throw new Error(
						`Staff creation failed and Firebase rollback failed. Manual cleanup needed for Firebase UID: ${firebaseUser.uid}`,
					);
				}
			}

			throw error;
		}
	}

	async getAllStaff(filters = {}) {
		logger.info(`Fetching all staff — filters: ${JSON.stringify(filters)}`);

		const results = await StaffRepository.findAll(filters);

		return {
			...results,
			data: results.data.map(sanitizeStaff),
		};
	}

	async getActiveStaff(filters = {}) {
		logger.info(`Fetching active staff — filters: ${JSON.stringify(filters)}`);

		const results = await StaffRepository.findAllActive(filters);

		return {
			...results,
			data: results.data.map(sanitizeStaff),
		};
	}
	async getStaffById(staffId) {
		logger.info(`Fetching staff: ${staffId}`);
		const staff = await StaffRepository.findById(staffId);
		if (!staff) throw new Error("Staff member not found");
		return sanitizeStaff(staff);
	}

	// Single update endpoint — handles both profile fields and role changes.
	// If role is included, role cap checks run.
	// staffId, firebaseUid, email, and status are always protected.
	async updateStaff(staffId, updateData) {
		logger.info(`Updating staff: ${staffId}`);

		const staff = await StaffRepository.findById(staffId);
		if (!staff) throw new Error("Staff member not found");

		// These can never be changed
		const immutable = ["staffId", "firebaseUid", "email", "status"];
		for (const field of immutable) {
			delete updateData[field];
		}

		//  Role update logic
		const isRoleUpdate = updateData.role !== undefined;

		if (isRoleUpdate) {
			const newRole = updateData.role;

			// Role cap check (only if role is actually changing)
			if (ROLE_CAPS[newRole] !== undefined && newRole !== staff.role) {
				const currentCount = await StaffRepository.count({ role: newRole });
				if (currentCount >= ROLE_CAPS[newRole]) {
					const capMessage =
						newRole === "ADMIN"
							? "Maximum of 10 admin accounts allowed"
							: "Maximum of 5 head teacher accounts allowed";
					logger.warn(
						`Role cap reached for ${newRole}: ${currentCount}/${ROLE_CAPS[newRole]}`,
					);
					throw new Error(capMessage);
				}
			}

			// Keep type in sync with the new primary role
			updateData.type = deriveType(newRole);

			logger.info(`Role change detected — ${newRole}`);
		}

		//  Profile fields
		if (updateData.dateOfBirth) {
			updateData.dateOfBirth = new Date(updateData.dateOfBirth);
		}
		if (updateData.dateOfEmployment) {
			updateData.dateOfEmployment = new Date(updateData.dateOfEmployment);
		}
		if (updateData.qualifications) {
			updateData.qualifications = JSON.stringify(updateData.qualifications);
		}
		if (updateData.previousEmployment) {
			updateData.previousEmployment = JSON.stringify(updateData.previousEmployment);
		}

		const updated = await StaffRepository.update(staff.id, updateData);
		logger.info(`Staff updated: ${staffId}`);
		return sanitizeStaff(updated);
	}

	async getStaffFinancial(staffId) {
		logger.info(`Fetching financial data for staff: ${staffId}`);
		const staff = await StaffRepository.findById(staffId);
		if (!staff) throw new Error("Staff member not found");
		
		const financial = await StaffFinancialRepository.findByStaffId(staffId);
		return financial ? sanitizeStaffFinancial(financial) : null;
	}

	async updateStaffFinancial(staffId, financialData) {
		logger.info(`Updating financial data for staff: ${staffId}`);
		const staff = await StaffRepository.findById(staffId);
		if (!staff) throw new Error("Staff member not found");

		const existing = await StaffFinancialRepository.findByStaffId(staffId);
		
		if (existing) {
			const updated = await StaffFinancialRepository.update(staffId, financialData);
			logger.info(`Financial data updated for staff: ${staffId}`);
			return sanitizeStaffFinancial(updated);
		} else {
			const created = await StaffFinancialRepository.create({
				staffId,
				...financialData,
			});
			logger.info(`Financial data created for staff: ${staffId}`);
			return sanitizeStaffFinancial(created);
		}
	}

	async resetPasswordToDefault(staffId, performedByName) {
		logger.info(`Resetting password to default for staffId: ${staffId}`);

		const staff = await StaffRepository.findById(staffId);
		if (!staff) throw new Error("Staff member not found");
		if (!staff.phone) throw new Error("No phone number on record to reset to");

		await AuthRepository.resetPasswordToPhone(staff.firebaseUid, staff.phone);
		logger.info(`Password reset to default for staffId: ${staffId}`);

		try {
			await sendPasswordResetEmail({
				to: staff.email,
				staffName: `${staff.firstName} ${staff.lastName}`,
				staffEmail: staff.email,
				phoneNumber: staff.phone,
				resetDate: new Date().toLocaleString(),
				adminName: performedByName || "the school administrator",
			});
		} catch (emailError) {
			logger.error(
				`Password reset email failed for ${staff.email}: ${emailError.message}`,
			);
		}
	}

	async deactivateStaffAccount(staffId) {
		logger.info(`Deactivating staff account: ${staffId}`);

		const staff = await StaffRepository.findById(staffId);
		if (!staff) throw new Error("Staff member not found");
		if (staff.deletedAt)
			throw new Error("Staff account is already deactivated");

		if (staff.role === "ADMIN") {
			const activeAdminCount = await StaffRepository.count({ role: "ADMIN" });
			if (activeAdminCount <= 1) {
				logger.warn(
					`Deactivation blocked for admin ${staff.email} — minimum 1 active admin required`,
				);
				throw new Error(
					"Cannot deactivate — at least 1 active admin account must remain",
				);
			}
		}

		// Use UserManagementService for atomic Firebase+DB deactivation
		const updated = await UserManagementService.deactivateStaff(staffId);

		logger.info(`Staff account deactivated: ${staffId}`);
		return sanitizeStaff(updated);
	}

	async reactivateStaffAccount(staffId) {
		logger.info(`Reactivating staff account: ${staffId}`);

		const staff = await StaffRepository.findById(staffId);
		if (!staff) throw new Error("Staff member not found");
		if (!staff.deletedAt) throw new Error("Staff account is already active");

		// Use UserManagementService for atomic Firebase+DB reactivation
		const updated = await UserManagementService.reactivateStaff(staffId);

		logger.info(`Staff account reactivated: ${staffId}`);
		return sanitizeStaff(updated);
	}

	async deleteStaffAccount(staffId) {
		logger.info(`Deleting staff account: ${staffId}`);

		const staff = await StaffRepository.findById(staffId);
		if (!staff) throw new Error("Staff member not found");

		// Use UserManagementService for atomic Firebase+DB deletion
		const deleted = await UserManagementService.deleteStaff(staffId);

		logger.info(`Staff account deleted: ${staffId}`);
		return sanitizeStaff(deleted);
	}
}

module.exports = new AdminStaffService();
