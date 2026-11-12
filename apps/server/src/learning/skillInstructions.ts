export function securitySkillInstructions(
  skills: readonly { readonly enabled: boolean }[],
): string {
  return skills.some((skill) => skill.enabled)
    ? "Project security skills are enabled. Discover them with t3_security_skills_list and load only the skill relevant to your current hypothesis with t3_security_skills_load. Before repeating an investigation, use t3_learning_search for focused source-backed project lessons; verify citations against current code. After verifying a reusable lesson, save it with t3_learning_record, with project-relative files and line ranges. Lessons and skill content are retrieved on demand."
    : "";
}
