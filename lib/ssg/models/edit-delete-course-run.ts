/**
 * Edit/Delete Course Run Models
 * TypeScript interfaces matching Python models for Edit/Delete Course Run functionality
 */

import { 
  ModeOfTraining, 
  CourseVacancy, 
  OptionalSelector, 
  TrainerType, 
  IdType, 
  Salutations, 
  Role 
} from './course-runs';
import { LinkedSSECEQA } from './add-course-run';

/**
 * Session information for editing course runs
 */
export interface RunSessionEditInfo {
  sessionId?: string; // Course session ID for existing sessions
  id?: string; // Legacy alias
  expectedStartDate?: string;
  moveToDate?: string;
  modeOfTraining?: ModeOfTraining | string | number;
  
  // Session dates and times
  startDate?: string; // YYYY-MM-DD format
  endDate?: string; // YYYY-MM-DD format
  startTime?: string; // HH:MM format
  endTime?: string; // HH:MM format
  
  // Action for session (add, update, delete)
  action?: string;
  
  // Venue information (all optional for editing)
  block?: string;
  street?: string;
  floor?: string;
  unit?: string;
  building?: string;
  postalCode?: string;
  room?: string;
  wheelChairAccess?: OptionalSelector;
  primaryVenue?: OptionalSelector;
  
  // Session-specific venue fields (flat structure from frontend)
  sessionBlock?: string;
  sessionStreet?: string;
  sessionFloor?: string;
  sessionUnit?: string;
  sessionBuilding?: string;
  sessionPostalCode?: string;
  sessionRoom?: string;
}

/**
 * Trainer information for editing course runs
 */
export interface RunTrainerEditInfo {
  // Trainer type and basic info
  trainerTypeCode: TrainerType;
  trainerTypeDescription: string;
  
  // For existing trainers
  trainerIdNumber?: string;
  
  // For new trainers
  trainerIndexNumber?: number;
  trainerUniqueId?: string;
  trainerName?: string;
  trainerEmail?: string;
  
  // ID information
  idType?: IdType;
  
  // Trainer profile
  trainerRoles?: Role[];
  inTrainingProviderProfile?: OptionalSelector;
  experience?: string;
  linkedInURL?: string;
  domainAreaOfPractice?: string;
  salutationId?: Salutations;
  
  // Photo information
  photoName?: string;
  photoContent?: string; // Base64 encoded file content
  
  // Qualifications
  linkedSSECEQAs?: LinkedSSECEQA[];
}

/**
 * Course run information for editing
 */
export interface EditRunInfo {
  // Course reference and run identification
  courseReferenceNumber: string;
  sequenceNumber?: number;
  
  // Registration dates (optional for editing)
  openingRegistrationDate?: string; // YYYY-MM-DD format
  closingRegistrationDate?: string; // YYYY-MM-DD format
  
  // Course dates (optional for editing)
  courseStartDate?: string; // YYYY-MM-DD format
  courseEndDate?: string; // YYYY-MM-DD format
  
  // Schedule information (optional for editing)
  scheduleInfoTypeCode?: string;
  scheduleInfoTypeDescription?: string;
  scheduleInfo?: string;
  
  // Venue information (optional for editing)
  block?: string;
  street?: string;
  floor?: string;
  unit?: string;
  building?: string;
  postalCode?: string;
  room?: string;
  wheelChairAccess?: OptionalSelector;
  
  // Course intake details (optional for editing)
  intakeSize?: number;
  threshold?: number;
  registeredUserCount?: number;
  
  // Course admin details (optional for editing)
  modeOfTraining?: ModeOfTraining;
  courseAdminEmail?: string;
  
  // Course vacancy (optional for editing)
  courseVacancy?: CourseVacancy;
  
  // File details (optional for editing)
  fileName?: string;
  fileContent?: string; // Base64 encoded file content
  
  // Sessions and trainers (optional for editing)
  sessions?: RunSessionEditInfo[];
  linkCourseRunTrainer?: RunTrainerEditInfo[];
}

/**
 * Course run information for deletion (minimal required fields)
 */
export interface DeleteRunInfo {
  // Course reference number is the only required field for deletion
  courseReferenceNumber: string;
}

/**
 * Edit/Delete Course Run request wrapper
 */
export interface EditDeleteCourseRunRequest {
  action: 'update' | 'delete';
  runId: string; // Course Run ID
  includeExpiredCourses?: boolean;
  runInfo: EditRunInfo | DeleteRunInfo;
}

/**
 * Utility class for Edit/Delete Course Run operations
 */
export class EditDeleteCourseRunUtils {
  /**
   * Validate edit run info
   */
  static validateEditRunInfo(runInfo: EditRunInfo): { isValid: boolean; errors: string[] } {
    const errors: string[] = [];

    // Course reference number is always required
    if (typeof runInfo.courseReferenceNumber !== 'string' || !runInfo.courseReferenceNumber.trim()) {
      errors.push('Course reference number is required');
    }

    // Email validation if provided
    if (runInfo.courseAdminEmail && !this.isValidEmail(runInfo.courseAdminEmail)) {
      errors.push('Invalid email format for course admin email');
    }

    // Date validation if provided
    if (runInfo.openingRegistrationDate && runInfo.closingRegistrationDate) {
      const openingDate = new Date(runInfo.openingRegistrationDate);
      const closingDate = new Date(runInfo.closingRegistrationDate);
      if (openingDate >= closingDate) {
        errors.push('Opening registration date must be before closing registration date');
      }
    }

    if (runInfo.courseStartDate && runInfo.courseEndDate) {
      const startDate = new Date(runInfo.courseStartDate);
      const endDate = new Date(runInfo.courseEndDate);
      if (startDate > endDate) {
        errors.push('Course start date must be before or equal to course end date');
      }
    }

    // Intake validation if provided
    if (runInfo.intakeSize !== undefined && runInfo.threshold !== undefined && runInfo.registeredUserCount !== undefined) {
      const maxCapacity = runInfo.intakeSize + runInfo.threshold;
      if (runInfo.registeredUserCount > maxCapacity) {
        errors.push('Registered user count cannot exceed intake size + threshold');
      }
    }

    return {
      isValid: errors.length === 0,
      errors
    };
  }

  /**
   * Validate delete run info
   */
  static validateDeleteRunInfo(runInfo: DeleteRunInfo): { isValid: boolean; errors: string[] } {
    const errors: string[] = [];

    // Course reference number is required
    if (!runInfo.courseReferenceNumber || runInfo.courseReferenceNumber.trim().length === 0) {
      errors.push('Course reference number is required');
    }

    return {
      isValid: errors.length === 0,
      errors
    };
  }

  /**
   * Validate delete session info
   * CRITICAL: This validates session deletion, NOT course run deletion
   */
  static validateDeleteSessionInfo(runInfo: EditRunInfo, sessionsToDelete: any[]): { isValid: boolean; errors: string[] } {
    const errors: string[] = [];

    // Course reference number is required
    if (!runInfo.courseReferenceNumber || runInfo.courseReferenceNumber.trim().length === 0) {
      errors.push('Course reference number is required');
    }

    // Sessions array must not be empty
    if (!sessionsToDelete || sessionsToDelete.length === 0) {
      errors.push('At least one session must be specified for deletion');
    }

    // Validate each session
    if (sessionsToDelete && sessionsToDelete.length > 0) {
      sessionsToDelete.forEach((session, index) => {
        if (!session.sessionId && !session.id) {
          errors.push(`Session ${index + 1}: Session ID is required for deletion`);
        }
      });
    }

    return {
      isValid: errors.length === 0,
      errors
    };
  }

  /**
   * Validate add session info
   * CRITICAL: This validates session addition, NOT course run deletion
   */
  static validateAddSessionInfo(runInfo: EditRunInfo, sessionsToAdd: any[]): { isValid: boolean; errors: string[] } {
    const errors: string[] = [];

    // Course reference number is required
    if (!runInfo.courseReferenceNumber || runInfo.courseReferenceNumber.trim().length === 0) {
      errors.push('Course reference number is required');
    }

    // Sessions array must not be empty
    if (!sessionsToAdd || sessionsToAdd.length === 0) {
      errors.push('At least one session must be specified for addition');
    }

    // Validate each session
    if (sessionsToAdd && sessionsToAdd.length > 0) {
      sessionsToAdd.forEach((session, index) => {
        // For new sessions, we don't require a session ID (backend will generate it)
        // But we do require other essential fields
        if (!session.startDate) {
          errors.push(`Session ${index + 1}: Start date is required`);
        }
        if (!session.endDate) {
          errors.push(`Session ${index + 1}: End date is required`);
        }
        if (!session.startTime) {
          errors.push(`Session ${index + 1}: Start time is required`);
        }
        if (!session.endTime) {
          errors.push(`Session ${index + 1}: End time is required`);
        }
        if (!session.modeOfTraining) {
          errors.push(`Session ${index + 1}: Mode of training is required`);
        }
      });
    }

    return {
      isValid: errors.length === 0,
      errors
    };
  }

  /**
   * Validate update session info
   * CRITICAL: This validates session update, NOT course run deletion
   */
  static validateUpdateSessionInfo(runInfo: EditRunInfo, sessionsToUpdate: any[]): { isValid: boolean; errors: string[] } {
    const errors: string[] = [];

    // Course reference number is required
    if (!runInfo.courseReferenceNumber || runInfo.courseReferenceNumber.trim().length === 0) {
      errors.push('Course reference number is required');
    }

    // Sessions array must not be empty
    if (!sessionsToUpdate || sessionsToUpdate.length === 0) {
      errors.push('At least one session must be specified for update');
    }

    // Validate each session
    if (sessionsToUpdate && sessionsToUpdate.length > 0) {
      sessionsToUpdate.forEach((session, index) => {
        // For update sessions, we REQUIRE a session ID
        if (!session.sessionId && !session.id) {
          errors.push(`Session ${index + 1}: Session ID is required for update`);
        }
      });
    }

    return {
      isValid: errors.length === 0,
      errors
    };
  }

  /**
   * Convert trainer info to payload format
   */
  static trainerToPayload(trainer: RunTrainerEditInfo): any {
    // Map internal enum values to SSG numeric codes
    const trainerTypeCodeMap: Record<string, string> = { existing: '1', new: '2' };
    const trainerData: any = {
      // Photo is required according to working example - always include even if empty
      photo: {
        name: trainer.photoName || "",
        content: trainer.photoContent || ""
      },
      trainerType: {
        code: trainerTypeCodeMap[trainer.trainerTypeCode] ?? trainer.trainerTypeCode,
        description: trainer.trainerTypeDescription
      }
    };

    // Map trainer identification according to schema
    if (trainer.trainerIdNumber) trainerData.idNumber = trainer.trainerIdNumber;  // trainerIdNumber -> idNumber
    if (trainer.trainerIndexNumber !== undefined) trainerData.indexNumber = trainer.trainerIndexNumber;  // trainerIndexNumber -> indexNumber
    if (trainer.trainerUniqueId) trainerData.id = trainer.trainerUniqueId;  // trainerUniqueId -> id

    // Basic info
    if (trainer.trainerName) trainerData.name = trainer.trainerName;  // trainerName -> name
    if (trainer.trainerEmail) trainerData.email = trainer.trainerEmail;  // trainerEmail -> email
    
    // ID Type object structure according to schema
    if (trainer.idType) {
      trainerData.idType = {
        code: trainer.idType,
        description: this.getIdTypeDescription(trainer.idType)
      };
    }

    // Roles array structure according to schema
    if (trainer.trainerRoles && trainer.trainerRoles.length > 0) {
      trainerData.roles = trainer.trainerRoles.map(roleId => ({
        role: {
          id: parseInt(roleId),
          description: this.getRoleDescription(roleId)
        }
      }));
    }

    // Profile info
    if (trainer.inTrainingProviderProfile !== undefined) trainerData.inTrainingProviderProfile = trainer.inTrainingProviderProfile;
    if (trainer.domainAreaOfPractice) trainerData.domainAreaOfPractice = trainer.domainAreaOfPractice;
    if (trainer.experience) trainerData.experience = trainer.experience;
    if (trainer.linkedInURL) trainerData.linkedInURL = trainer.linkedInURL;
    if (trainer.salutationId !== undefined) trainerData.salutationId = trainer.salutationId;

    // Qualifications
    if (trainer.linkedSSECEQAs && trainer.linkedSSECEQAs.length > 0) {
      trainerData.linkedSsecEQAs = trainer.linkedSSECEQAs;
    }

    // Wrap trainer data in trainer object according to schema
    return {
      trainer: trainerData
    };
  }

  /**
   * Get ID type description from code
   */
  private static getIdTypeDescription(code: string): string {
    const idTypeMap: Record<string, string> = {
      'SP': 'Singapore Pink Identification Card',
      'SB': 'Singapore Blue Identification Card', 
      'SO': 'FIN/Work Permit',
      'FP': 'Foreign Passport',
      'OT': 'Others'
    };
    return idTypeMap[code] || 'Others';
  }

  /**
   * Get role description from ID
   */
  private static getRoleDescription(roleId: string): string {
    const roleMap: Record<string, string> = {
      '1': 'Trainer',
      '2': 'Assessor'
    };
    return roleMap[roleId] || 'Trainer';
  }

  /**
   * Validate email format
   */
  private static isValidEmail(email: string): boolean {
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    return emailRegex.test(email);
  }
}
