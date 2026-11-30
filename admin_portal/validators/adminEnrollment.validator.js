const { TERM_VALUES, ENROLLMENT_STATUS_VALUES } = require("../../utils/enums");

const enrollStudentSchema = {
	body: {
		studentId: {
			in: ["body"],
			notEmpty: { errorMessage: "studentId is required" },
		},
		classId: {
			in: ["body"],
			notEmpty: { errorMessage: "classId is required" },
		},
		academicYear: {
			in: ["body"],
			notEmpty: { errorMessage: "academicYear is required" },
		},
		term: {
			in: ["body"],
			isIn: {
				args: [TERM_VALUES],
				errorMessage: "Invalid term",
			},
		},
	},
};

// GET /class/:classId:
// academicYear and term are required query params, status optional.
const enrollmentListQuerySchema = {
	query: {
		academicYear: {
			in: ["query"],
			notEmpty: { errorMessage: "academicYear is required" },
		},
		term: {
			in: ["query"],
			isIn: {
				args: [TERM_VALUES],
				errorMessage: "term is required",
			},
		},
		status: {
			in: ["query"],
			optional: true,
			isIn: {
				args: [ENROLLMENT_STATUS_VALUES],
				errorMessage: "Invalid status",
			},
		},
	},
};

const transferStudentSchema = {
	body: {
		newClassId: {
			in: ["body"],
			notEmpty: { errorMessage: "newClassId is required" },
		},
	},
};

const bulkTransferSchema = {
	body: {
		transfers: {
			in: ["body"],
			isArray: { errorMessage: "transfers must be an array" },
			notEmpty: { errorMessage: "At least one transfer is required" },
			custom: {
				options: (value) => {
					if (!Array.isArray(value)) return false;
					return value.every(transfer =>
						transfer.enrollmentId && transfer.newClassId
					);
				},
				errorMessage: "Each transfer must have enrollmentId and newClassId",
			},
		},
	},
};

const assignFromPoolSchema = {
	body: {
		classId: {
			in: ["body"],
			notEmpty: { errorMessage: "classId is required" },
		},
	},
};

const startNextTermSchema = {
	body: {
		targetTerm: {
			in: ["body"],
			isIn: {
				args: [TERM_VALUES],
				errorMessage: "Invalid term",
			},
		},
	},
};

const executePromotionSchema = {
	body: {
		actions: {
			in: ["body"],
			isArray: { errorMessage: "actions must be an array" },
			notEmpty: { errorMessage: "At least one action is required" },
			custom: {
				options: (value) => {
					if (!Array.isArray(value)) return false;
					return value.every(action =>
						action.studentId &&
						action.action &&
						["PROMOTE", "REPEAT", "GRADUATE", "LEFT_SCHOOL", "NEEDS_DECISION"].includes(action.action)
					);
				},
				errorMessage: "Each action must have studentId and valid action",
			},
		},
	},
};

module.exports = {
	enrollStudentSchema,
	enrollmentListQuerySchema,
	transferStudentSchema,
	bulkTransferSchema,
	assignFromPoolSchema,
	startNextTermSchema,
	executePromotionSchema,
};
