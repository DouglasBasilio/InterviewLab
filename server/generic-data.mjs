export function genericDataset() {
  return { version: 1, localPlaybook: '', browserProfiles: {}, records: {
    CV_PROFILE: { identity: { name: '', defaultTitle: '', phones: [], email: '', linkedin: '', citizenship: '' },
      summary: {}, experienceGaps: [], residenceHistory: [], sourceNotes: [], conflicts: [], declaredSkills: [],
      nonProfessionalExposure: [], knowledge: [], confirmationCandidates: [], skillGroups: [], experiences: [], education: [],
      professionalSummary: 'Candidate information has not been provided.' },
    TECHNICAL: [], PERSONAL: [], PROFILE: { name: 'No candidate profile', role: '', requisition: '', sources: [], checks: [], fit: [], plan: [] },
    LESSONS: {}, REFERENCES: [], PLAYBOOK_ANSWERS: {}, EXPERIENCE_INDEX: [], EXPERIENCE_BOUNDARIES: [],
    COMPANY_ALIASES: {}, CURRENT_COMPANY: '', CURRENT_PROJECT_FACT_LABELS: { $regex: '(?!)', flags: '' }, CURRENT_PROJECT_SECTIONS: []
  } };
}
