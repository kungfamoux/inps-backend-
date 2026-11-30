const prisma = require("../../lib/prisma");

// Level progression for automatic promotion
const LEVEL_SEQUENCE = {
  "DAYCARE": "PRENURSERY",
  "PRENURSERY": "NURSERY_1",
  "NURSERY_1": "NURSERY_2",
  "NURSERY_2": "NURSERY_3",
  "NURSERY_3": "PRIMARY_1",
  "PRIMARY_1": "PRIMARY_2",
  "PRIMARY_2": "PRIMARY_3",
  "PRIMARY_3": "PRIMARY_4",
  "PRIMARY_4": "PRIMARY_5",
  "PRIMARY_5": null, // Skip - manual handling
  "PRIMARY_6": "GRADUATED",
};

function getNextLevel(currentLevel) {
  return LEVEL_SEQUENCE[currentLevel];
}

// Derive level from class name instead of relying on class.level field
function deriveLevelFromClassName(className) {
  if (!className) return null;

  const name = className.toLowerCase();

  // Match patterns
  if (name.includes('daycare')) return 'DAYCARE';
  if (name.includes('pre-nursery') || name.includes('prenursery')) return 'PRENURSERY';
  if (name.includes('nursery 1') || name.includes('nursery1')) return 'NURSERY_1';
  if (name.includes('nursery 2') || name.includes('nursery2')) return 'NURSERY_2';
  if (name.includes('nursery 3') || name.includes('nursery3')) return 'NURSERY_3';
  if (name.includes('primary 1') || name.includes('primary1')) return 'PRIMARY_1';
  if (name.includes('primary 2') || name.includes('primary2')) return 'PRIMARY_2';
  if (name.includes('primary 3') || name.includes('primary3')) return 'PRIMARY_3';
  if (name.includes('primary 4') || name.includes('primary4')) return 'PRIMARY_4';
  if (name.includes('primary 5') || name.includes('primary5')) return 'PRIMARY_5';
  if (name.includes('primary 6') || name.includes('primary6')) return 'PRIMARY_6';

  return null;
}

const enrollStudent = (data, db = prisma) => db.enrollment.create({ data });

const enrollStudentWithCount = async (data, db = prisma) => {
	return db.$transaction(async (tx) => {

		const student = await tx.student.findUnique({
			where: { 
				admissionNumber: data.studentId,
				deletedAt: null  // Only find active (non-deleted) students
			},
			select: { id: true, status: true },
		});

		if (!student) throw new Error("Student not found");
		if (student.status !== "ACTIVE")
			throw new Error("Only active students can be enrolled");

		let enrollment;
		try {
			enrollment = await tx.enrollment.create({
				data: { 
					studentId: student.id, // Use the actual database ID
					classId: data.classId,
					academicYear: data.academicYear,
					term: data.term,
					status: data.status ?? "ACTIVE" 
				},
			});
		} catch (err) {
			// Enrollment has exactly one unique constraint
			// (@@unique([studentId, academicYear, term])), so any P2002
			// from this specific call can only mean this exact duplicate.
			if (err.code === "P2002") {
				throw new Error("Student already enrolled for this term");
			}
			throw err;
		}

		// Update class enrollment count
		await tx.class.update({
			where: { id: data.classId },
			data: { currentEnrollment: { increment: 1 } },
		});

		return enrollment;
	});
};

const findActiveEnrollment = async (studentId, db = prisma) => {
	// studentId can be either admissionNumber or database ID
	// Try admissionNumber first (from frontend), fallback to ID
	const student = await db.student.findFirst({
		where: { 
			deletedAt: null,
			OR: [
				{ admissionNumber: studentId },
				{ id: studentId }
			]
		},
		select: { id: true }
	});

	if (!student) return null;

	return db.enrollment.findFirst({
		where: { studentId: student.id, status: "ACTIVE" },
		include: { class: true },
		orderBy: { createdAt: "desc" },
	});
};

const findEnrollmentsBySession = async (studentId, academicYear, db = prisma) => {
	// studentId can be either admissionNumber or database ID
	const student = await db.student.findFirst({
		where: { 
			deletedAt: null,
			OR: [
				{ admissionNumber: studentId },
				{ id: studentId }
			]
		},
		select: { id: true }
	});

	if (!student) return [];

	return db.enrollment.findMany({
		where: { studentId: student.id, academicYear },
		include: { class: true },
		orderBy: { createdAt: "asc" },
	});
};

const findEnrollmentsByClass = async (
	classId,
	academicYear,
	term,
	status = "ACTIVE",
	db = prisma,
) => {
	// Validate class exists first
	const classExists = await db.class.findUnique({
		where: { id: classId },
		select: { id: true }
	});

	if (!classExists) {
		return []; // Return empty array if class doesn't exist
	}

	return db.enrollment.findMany({
		where: { classId, academicYear, term, status },
		include: {
			student: {
				select: {
					admissionNumber: true,
					firstName: true,
					lastName: true,
					gender: true,
					passportPhoto: true,
				},
			},
			class: true,
		},
	});
};

const findPendingEnrollments = (classId, db = prisma) =>
	db.enrollment.findMany({
		where: { classId, status: "PENDING" },
		include: {
			student: {
				select: {
					admissionNumber: true,
					firstName: true,
					lastName: true,
					gender: true,
				},
			},
		},
	});

const updateEnrollment = (id, data, db = prisma) =>
	db.enrollment.update({ where: { id }, data });

const transferStudent = async (enrollmentId, newClassId, db = prisma) => {
	return db.$transaction(async (tx) => {
		const enrollment = await tx.enrollment.findUnique({
			where: { id: enrollmentId },
			select: { id: true, classId: true, status: true, academicYear: true, term: true },
		});

		if (!enrollment) throw new Error("Enrollment not found");
		if (enrollment.status !== "ACTIVE")
			throw new Error("Only active students can be transferred");
		if (enrollment.classId === newClassId)
			throw new Error("Student already in this class");

		const newClass = await tx.class.findUnique({
			where: { id: newClassId },
			select: { id: true },
		});

		if (!newClass) throw new Error("Class not found");

		// FIX: CROSS-TERM TRANSFER BLOCKING
		// Fetch current term from SchoolConfig to validate same-term transfer
		const schoolConfig = await tx.schoolConfig.findUnique({
			where: { id: "singleton" }
		});

		if (schoolConfig) {
			const currentTerm = await tx.academicTerm.findUnique({
				where: { id: schoolConfig.currentTermId },
				include: { session: true }
			});

			if (currentTerm) {
				// FIX: Verify student's enrollment is in current term/session
				if (enrollment.academicYear !== currentTerm.session.session ||
					enrollment.term !== currentTerm.term) {
					throw new Error("Cannot transfer a student from a previous term");
				}

				// FIX: Only check that target Class is ACTIVE (not that it has enrollments)
				const targetClass = await tx.class.findUnique({
					where: { id: newClassId }
				});

				if (!targetClass || targetClass.status !== "ACTIVE") {
					throw new Error("Target class is not active");
				}
			}
		}

		// Update old class enrollment count
		await tx.class.update({
			where: { id: enrollment.classId },
			data: { currentEnrollment: { decrement: 1 } },
		});

		// Update new class enrollment count
		await tx.class.update({
			where: { id: newClassId },
			data: { currentEnrollment: { increment: 1 } },
		});

		return tx.enrollment.update({
			where: { id: enrollmentId },
			data: {
				previousClassId: enrollment.classId,
				classId: newClassId,
				transferredAt: new Date(),
				transferCount: { increment: 1 },
			},
		});
	});
};

const bulkTransferStudents = async (transfers, db = prisma) => {
	const results = [];

	for (const transfer of transfers) {
		// Wrap each transfer in its own transaction for partial success
		try {
			const result = await transferStudent(transfer.enrollmentId, transfer.newClassId, db);
			results.push({
				enrollmentId: transfer.enrollmentId,
				success: true,
				data: result
			});
		} catch (error) {
			results.push({
				enrollmentId: transfer.enrollmentId,
				success: false,
				error: error.message
			});
		}
	}

	return results;
};

const deleteEnrollment = (id, db = prisma) =>
	db.enrollment.delete({ where: { id } });

const countEnrollments = (filters = {}, db = prisma) =>
	db.enrollment.count({ where: filters });

const countEnrollmentsByClass = (classId, db = prisma) =>
	db.enrollment.count({ where: { classId } });

const countActiveEnrollmentsByClass = (classId, db = prisma) =>
	db.enrollment.count({ where: { classId, status: "ACTIVE" } });

const countPendingEnrollmentsByClass = (classId, db = prisma) =>
	db.enrollment.count({ where: { classId, status: "PENDING" } });

const findEnrollmentById = (id, db = prisma) =>
	db.enrollment.findUnique({
		where: { id },
		include: {
			student: {
				select: {
					admissionNumber: true,
					firstName: true,
					lastName: true,
					gender: true,
				},
			},
			class: true,
		},
	});

const findEnrollmentByStudentAndTerm = (studentId, academicYear, term, db = prisma) =>
	db.enrollment.findFirst({
		where: { studentId, academicYear, term },
		include: {
			class: true,
		},
	});

// PROMOTION

const findActiveStudentsForSession = async (sessionName, db = prisma) => {
	const session = await db.academicSession.findUnique({
		where: { session: sessionName },
	});

	if (!session) return [];

	return db.student.findMany({
		where: {
			status: "ACTIVE",
			deletedAt: null,
			enrollments: {
				some: { sessionId: session.id },
			},
		},
	});
};

const findResultsByStudentIdsAndSession = async (studentIds, sessionId, db = prisma) => {
	const results = await db.result.findMany({
		where: {
			studentId: { in: studentIds },
			sessionId,
		},
	});

	const resultsByStudent = new Map();
	for (const result of results) {
		if (!resultsByStudent.has(result.studentId)) {
			resultsByStudent.set(result.studentId, []);
		}
		resultsByStudent.get(result.studentId).push(result);
	}
	return resultsByStudent;
};

const findPromotionRunBySession = (sessionId, db = prisma) =>
	db.promotionRun.findUnique({
		where: { sessionId },
	});

const promoteStudentsToNextSession = async (sessionId, staffId) => {
	return prisma.$transaction(async (tx) => {
		// Get session with next session year
		const session = await tx.academicSession.findUnique({
			where: { id: sessionId },
			include: { terms: true },
		});

		if (!session) throw new Error("Session not found");

		// Calculate next session year (e.g., 2024/2025 → 2025/2026)
		const [startYear] = session.session.split('/');
		const nextSessionYear = `${parseInt(startYear) + 1}/${parseInt(startYear) + 2}`;

		// Check if next session exists, create if not
		let nextSession = await tx.academicSession.findUnique({
			where: { session: nextSessionYear },
		});

		if (!nextSession) {
			nextSession = await tx.academicSession.create({
				data: {
					session: nextSessionYear,
					status: "UPCOMING",
				},
			});
		}

		// Create promotion run
		const promotionRun = await tx.promotionRun.create({
			data: {
				sessionId,
				staffId,
				status: "COMPLETED",
				completedAt: new Date(),
			},
		});

		// Get all active students with their current enrollments
		const students = await tx.student.findMany({
			where: { status: "ACTIVE", deletedAt: null },
			include: {
				enrollments: {
					where: { sessionId },
					include: { class: true },
				},
			},
		});

		let promotedCount = 0;
		let graduatedCount = 0;
		let skippedCount = 0;

		for (const student of students) {
			const currentEnrollment = student.enrollments[0];
			const currentClassName = currentEnrollment?.class?.name;
			// Derive level from class name instead of using class.level field
			const currentLevel = deriveLevelFromClassName(currentClassName) || currentEnrollment?.class?.level;

			if (!currentLevel) continue;

			const nextLevel = getNextLevel(currentLevel);

			// Skip Primary 5 for manual handling
			if (currentLevel === "PRIMARY_5") {
				skippedCount++;
				await tx.promotionLog.create({
					data: {
						promotionRunId: promotionRun.id,
						studentId: student.id,
						fromLevel: currentLevel,
						toLevel: currentLevel,
						promoted: false,
						reason: "Manual handling required",
					},
				});
				continue;
			}

			// Graduate Primary 6
			if (nextLevel === "GRADUATED") {
				await tx.student.update({
					where: { id: student.id },
					data: { status: "GRADUATED" },
				});

				await tx.promotionLog.create({
					data: {
						promotionRunId: promotionRun.id,
						studentId: student.id,
						fromLevel: currentLevel,
						toLevel: "GRADUATED",
						promoted: true,
					},
				});

				graduatedCount++;
				continue;
			}

			// FIX: Section mapping with pattern matching (no level field dependency)
			const className = currentEnrollment.class.name; // e.g., "Primary 1 Blue"
			const sectionName = className.split(' ').pop(); // Extract "Blue"

			// Try to find matching section in next level first by name pattern
			let nextClass = await tx.class.findFirst({
				where: {
					status: "ACTIVE",
					name: { contains: sectionName, mode: "insensitive" }
				}
			});

			// Filter to classes that match the next level pattern
			if (nextClass && nextLevel) {
				const nextClassLevel = deriveLevelFromClassName(nextClass.name);
				if (nextClassLevel !== nextLevel) {
					nextClass = null; // Doesn't match the target level
				}
			}

			// FALLBACK: If no matching section, use least enrolled class
			if (!nextClass) {
				const allClasses = await tx.class.findMany({
					where: { status: "ACTIVE" }
				});

				// Filter classes that match the next level pattern
				const candidateClasses = allClasses.filter(cls => {
					const clsLevel = deriveLevelFromClassName(cls.name);
					return clsLevel === nextLevel;
				});

				// Sort by enrollment count
				candidateClasses.sort((a, b) => a.currentEnrollment - b.currentEnrollment);
				nextClass = candidateClasses[0] || null;
			}

			if (!nextClass) {
				await tx.promotionLog.create({
					data: {
						promotionRunId: promotionRun.id,
						studentId: student.id,
						fromLevel: currentLevel,
						toLevel: nextLevel,
						promoted: false,
						reason: "No active class found for next level",
					},
				});
				continue;
			}

			// Create new enrollment for next session
			await tx.enrollment.create({
				data: {
					studentId: student.id,
					classId: nextClass.id,
					academicYear: nextSessionYear,
					term: "FIRST_TERM",
					status: "PENDING",
				},
			});

			// FIX: Removed class enrollment count increment - will be recalculated

			await tx.promotionLog.create({
				data: {
					promotionRunId: promotionRun.id,
					studentId: student.id,
					fromLevel: currentLevel,
					toLevel: nextLevel,
					promoted: true,
				},
			});

			promotedCount++;
		}

		return {
			promoted: promotedCount,
			graduated: graduatedCount,
			skipped: skippedCount,
			total: students.length,
		};
	});
};

// START NEXT TERM
const startNextTerm = async (sessionId, targetTerm, staffId) => {
	return prisma.$transaction(async (tx) => {
		const session = await tx.academicSession.findUnique({
			where: { id: sessionId },
			include: { terms: true }
		});

		if (!session) throw new Error("Session not found");

		// Find the current term
		const currentTerm = session.terms.find(t => t.status === "CURRENT");
		if (!currentTerm) throw new Error("No current term found");

		// Validate target term exists in session
		const targetTermRecord = session.terms.find(t => t.term === targetTerm);
		if (!targetTermRecord) throw new Error("Target term not found in session");

		// FIX: Prevent same-term wipe
		if (currentTerm.term === targetTerm) {
			throw new Error("Target term is already the current term");
		}

		// Get all ACTIVE enrollments for current term
		const activeEnrollments = await tx.enrollment.findMany({
			where: {
				academicYear: session.session,
				term: currentTerm.term,
				status: "ACTIVE"
			},
			include: { class: true }
		});

		let clonedCount = 0;
		for (const enrollment of activeEnrollments) {
			// Mark current term enrollment as COMPLETED to prevent double-counting
			await tx.enrollment.update({
				where: { id: enrollment.id },
				data: { status: "COMPLETED" }
			});

			// Check if enrollment already exists for target term (FIX: use findFirst, not findUnique)
			const existing = await tx.enrollment.findFirst({
				where: {
					studentId: enrollment.studentId,
					academicYear: session.session,
					term: targetTerm
				}
			});

			if (existing) {
				// Activate existing PENDING enrollment
				if (existing.status === "PENDING") {
					await tx.enrollment.update({
						where: { id: existing.id },
						data: { status: "ACTIVE" }
					});
					clonedCount++;
				}
				continue;
			}

			// Clone enrollment for new term - ACTIVATE IMMEDIATELY
			await tx.enrollment.create({
				data: {
					studentId: enrollment.studentId,
					classId: enrollment.classId,
					academicYear: session.session,
					term: targetTerm,
					status: "ACTIVE"
				}
			});
			clonedCount++;
		}

		// Update term statuses
		await tx.academicTerm.update({
			where: { id: currentTerm.id },
			data: { status: "COMPLETED" }
		});

		await tx.academicTerm.update({
			where: { id: targetTermRecord.id },
			data: { status: "CURRENT" }
		});

		// Update SchoolConfig currentTermId
		await tx.schoolConfig.update({
			where: { id: "singleton" },
			data: { currentTermId: targetTermRecord.id }
		});

		return {
			sessionId,
			fromTerm: currentTerm.term,
			toTerm: targetTerm,
			clonedCount
		};
	}, { timeout: 30000 }); // FIX: Increase timeout for large schools
};

// RECALCULATE CLASS ENROLLMENTS
const recalculateClassEnrollments = async (sessionId) => {
	const session = await prisma.academicSession.findUnique({
		where: { id: sessionId }
	});

	if (!session) throw new Error("Session not found");

	// Get current term from SchoolConfig
	const schoolConfig = await prisma.schoolConfig.findUnique({
		where: { id: "singleton" }
	});

	if (!schoolConfig) throw new Error("School config not found");

	const currentTerm = await prisma.academicTerm.findUnique({
		where: { id: schoolConfig.currentTermId }
	});

	if (!currentTerm) throw new Error("Current term not found");

	const classes = await prisma.class.findMany({
		where: { status: "ACTIVE" }
	});

	for (const cls of classes) {
		// FIX: Filter by BOTH academicYear AND term to prevent double-counting
		const activeCount = await prisma.enrollment.count({
			where: {
				classId: cls.id,
				academicYear: session.session,
				term: currentTerm.term,
				status: "ACTIVE"
			}
		});

		await prisma.class.update({
			where: { id: cls.id },
			data: { currentEnrollment: activeCount }
		});
	}

	return { sessionId, classesUpdated: classes.length };
};

// PROMOTION PREVIEW
const getPromotionPreview = async (sessionId, classId = null) => {
	const session = await prisma.academicSession.findUnique({
		where: { id: sessionId },
		include: { terms: true }
	});

	if (!session) throw new Error("Session not found");

	// Get students - filter by class if specified
	// FIX: Use academicYear from session, not sessionId (schema uses academicYear)
	const students = await prisma.student.findMany({
		where: {
			status: "ACTIVE",
			deletedAt: null,
			enrollments: classId ? {
				some: {
					classId
				}
			} : undefined
		},
		include: {
			enrollments: {
				include: { class: true },
				orderBy: { createdAt: 'desc' },
				take: 1 // Get only the most recent enrollment
			}
		}
	});

	const preview = students.map(student => {
		const currentEnrollment = student.enrollments[0];
		const currentClassName = currentEnrollment?.class?.name;
		// Derive level from class name instead of using class.level field
		const currentLevel = deriveLevelFromClassName(currentClassName) || currentEnrollment?.class?.level;
		const nextLevel = getNextLevel(currentLevel);

		let defaultAction = "PROMOTE";
		let reason = "";

		if (!currentLevel) {
			defaultAction = "NEEDS_DECISION";
			reason = "No current level found";
		} else if (currentLevel === "PRIMARY_5") {
			defaultAction = "NEEDS_DECISION";
			reason = "Primary 5 requires manual decision (P6 or Secondary)";
		} else if (nextLevel === "GRADUATED") {
			defaultAction = "GRADUATE";
			reason = "Completing Primary 6";
		} else if (!nextLevel) {
			defaultAction = "NEEDS_DECISION";
			reason = "No next level defined";
		}

		return {
			studentId: student.id,
			admissionNumber: student.admissionNumber,
			firstName: student.firstName,
			lastName: student.lastName,
			currentLevel,
			currentClass: currentClassName,
			currentClassId: currentEnrollment?.classId,
			nextLevel,
			defaultAction,
			reason
		};
	});

	return preview;
};

// EXECUTE PROMOTION
const executePromotion = async (sessionId, staffId, actions) => {
	return prisma.$transaction(async (tx) => {
		const session = await tx.academicSession.findUnique({
			where: { id: sessionId },
			include: { terms: true }
		});

		if (!session) throw new Error("Session not found");

		// Calculate next session year
		const [startYear] = session.session.split('/');
		const nextSessionYear = `${parseInt(startYear) + 1}/${parseInt(startYear) + 2}`;

		// Create next session if needed
		let nextSession = await tx.academicSession.findUnique({
			where: { session: nextSessionYear }
		});

		if (!nextSession) {
			nextSession = await tx.academicSession.create({
				data: {
					session: nextSessionYear,
					status: "UPCOMING"
				}
			});
		}

		// Create promotion run
		const promotionRun = await tx.promotionRun.create({
			data: {
				sessionId,
				staffId,
				status: "COMPLETED",
				completedAt: new Date()
			}
		});

		let promotedCount = 0;
		let graduatedCount = 0;
		let repeatedCount = 0;
		let leftSchoolCount = 0;
		let needsDecisionCount = 0;

		for (const action of actions) {
			const student = await tx.student.findUnique({
				where: { id: action.studentId },
				include: {
					enrollments: {
						include: { class: true },
						orderBy: { createdAt: 'desc' },
						take: 1
					}
				}
			});

			if (!student) continue;

			const currentEnrollment = student.enrollments?.[0];
			const currentClassName = currentEnrollment?.class?.name;
			// Derive level from class name instead of using class.level field
			const currentLevel = deriveLevelFromClassName(currentClassName) || currentEnrollment?.class?.level;

			if (action.action === "GRADUATE") {
				await tx.student.update({
					where: { id: student.id },
					data: { status: "GRADUATED" }
				});
				graduatedCount++;
			} else if (action.action === "REPEAT") {
				// FIX: For REPEAT, use current classId (stay in same class)
				const repeatClassId = currentEnrollment?.classId;

				if (repeatClassId) {
					await tx.enrollment.create({
						data: {
							studentId: student.id,
							classId: repeatClassId,
							academicYear: nextSessionYear,
							term: "FIRST_TERM",
							status: "PENDING"
						}
					});
					repeatedCount++;
				}
			} else if (action.action === "LEFT_SCHOOL") {
				await tx.student.update({
					where: { id: student.id },
					data: { status: "WITHDRAWN" }
				});
				leftSchoolCount++;
			} else if (action.action === "PROMOTE") {
				const nextLevel = getNextLevel(currentLevel);

				// FIX: Use section mapping logic - derive next class by pattern matching
				const currentClassName = currentEnrollment?.class?.name;
				const sectionName = currentClassName?.split(' ').pop();

				// Try to find matching section in next level first by name pattern
				let nextClass = await tx.class.findFirst({
					where: {
						status: "ACTIVE",
						name: { contains: sectionName, mode: "insensitive" }
					}
				});

				// Filter to classes that match the next level pattern
				if (nextClass && nextLevel) {
					const nextClassLevel = deriveLevelFromClassName(nextClass.name);
					if (nextClassLevel !== nextLevel) {
						nextClass = null; // Doesn't match the target level
					}
				}

				// FALLBACK: If no matching section, use least enrolled class
				if (!nextClass) {
					const allClasses = await tx.class.findMany({
						where: { status: "ACTIVE" }
					});

					// Filter classes that match the next level pattern
					const candidateClasses = allClasses.filter(cls => {
						const clsLevel = deriveLevelFromClassName(cls.name);
						return clsLevel === nextLevel;
					});

					// Sort by enrollment count
					candidateClasses.sort((a, b) => a.currentEnrollment - b.currentEnrollment);
					nextClass = candidateClasses[0] || null;
				}

				if (nextClass) {
					await tx.enrollment.create({
						data: {
							studentId: student.id,
							classId: nextClass.id,
							academicYear: nextSessionYear,
							term: "FIRST_TERM",
							status: "PENDING"
						}
					});
					promotedCount++;
				}
			} else {
				needsDecisionCount++;
			}

			// Log action
			await tx.promotionLog.create({
				data: {
					promotionRunId: promotionRun.id,
					studentId: student.id,
					fromLevel: currentLevel,
					toLevel: action.targetLevel || (action.action === "REPEAT" ? currentLevel : getNextLevel(currentLevel)),
					promoted: action.action === "PROMOTE" || action.action === "GRADUATE",
					reason: action.reason || ""
				}
			});
		}

		return {
			promoted: promotedCount,
			graduated: graduatedCount,
			repeated: repeatedCount,
			leftSchool: leftSchoolCount,
			needsDecision: needsDecisionCount,
			total: actions.length
		};
	}, { timeout: 30000 }); // FIX: Increase timeout for large schools
};

module.exports = {
	enrollStudent,
	enrollStudentWithCount,
	findActiveEnrollment,
	findEnrollmentsBySession,
	findEnrollmentsByClass,
	findPendingEnrollments,
	updateEnrollment,
	transferStudent,
	bulkTransferStudents,
	deleteEnrollment,
	countEnrollments,
	countEnrollmentsByClass,
	countActiveEnrollmentsByClass,
	countPendingEnrollmentsByClass,
	findEnrollmentById,
	findEnrollmentByStudentAndTerm,
	findActiveStudentsForSession,
	findResultsByStudentIdsAndSession,
	findPromotionRunBySession,
	promoteStudentsToNextSession,
	startNextTerm,
	recalculateClassEnrollments,
	getPromotionPreview,
	executePromotion,
};
