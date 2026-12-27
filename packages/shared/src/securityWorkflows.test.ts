import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import { FindingId } from "@t3tools/contracts/finding";
import {
  SecurityWorkflowInputs,
  SecurityWorkflowTemplate,
} from "@t3tools/contracts/securityWorkflow";
import { ThreadTag } from "@t3tools/contracts/threadTags";
import {
  FINDING_WORKFLOW_TEMPLATE_IDS,
  SECURITY_WORKFLOW_TEMPLATES,
  findingIdFromTags,
  findingTag,
  renderFindingInput,
  renderSecurityWorkflow,
  securityWorkflowTag,
  securityWorkflowTemplateIdFromTags,
} from "./securityWorkflows.ts";

const decodeTemplate = Schema.decodeSync(SecurityWorkflowTemplate);
const decodeThreadTag = Schema.decodeSync(ThreadTag);
const decodeInputs = Schema.decodeSync(SecurityWorkflowInputs);

const inputs = {
  target: "/home/user/acme/app",
  scope: "Source only; exclude production.",
  finding: "An object ownership check is missing in api/documents.ts:42.",
  testCommand: "pnpm test documents",
};

describe("security workflow templates", () => {
  it("keeps a valid catalog: unique ids, usable tags, and the core templates", () => {
    const ids = SECURITY_WORKFLOW_TEMPLATES.map((template) => template.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toEqual(
      expect.arrayContaining([
        "repository-review",
        "finding-verification",
        "fix-candidate",
        "security-research",
      ]),
    );
    for (const template of SECURITY_WORKFLOW_TEMPLATES) {
      expect(decodeTemplate(template)).toEqual(template);
      expect(template.instructions.length).toBeGreaterThan(0);
      expect(template.inputs.map((field) => field.name)).toEqual(
        expect.arrayContaining(["target", "scope"]),
      );
      const tag = decodeThreadTag(securityWorkflowTag(template.id));
      expect(securityWorkflowTemplateIdFromTags(["other", tag])).toBe(template.id);
    }
    expect(securityWorkflowTemplateIdFromTags(["other"])).toBeNull();
  });

  it("renders every template's first message and names a missing required input", () => {
    for (const template of SECURITY_WORKFLOW_TEMPLATES) {
      const selection = { templateId: template.id, revision: template.revision };
      const rendered = renderSecurityWorkflow({
        ...selection,
        // Input text that looks like a placeholder stays literal.
        inputs: { ...inputs, target: "/home/user/{{scope}}/app" },
      });
      if ("problem" in rendered) throw new Error(`${template.id}: ${rendered.problem}`);
      expect(rendered.template).toBe(template);
      expect(rendered.prompt).toContain(`Template: ${template.id} (revision 1)`);
      expect(rendered.prompt).toContain("/home/user/{{scope}}/app");
      for (const field of template.inputs) {
        if (field.name !== "target")
          expect(rendered.prompt).toContain(inputs[field.name as keyof typeof inputs]);
        if (field.required) {
          expect(
            renderSecurityWorkflow({ ...selection, inputs: { ...inputs, [field.name]: "  " } }),
          ).toEqual({ problem: "missing-input", input: field.name });
        }
      }
      for (const step of template.instructions) expect(rendered.prompt).toContain(step);
    }
  });

  it("rejects unknown templates and revisions", () => {
    for (const selection of [
      { templateId: "unknown", revision: 1, inputs },
      { templateId: "repository-review", revision: 2, inputs },
    ])
      expect(renderSecurityWorkflow(selection)).toEqual({ problem: "unknown-template" });
  });

  it("tags a run with its finding and fills the finding input within the input limit", () => {
    const id = FindingId.make("3f0c2a7e-6c1d-4a55-9d0b-7a1e2c9b4f10");
    const tag = decodeThreadTag(findingTag(id));
    expect(findingIdFromTags([securityWorkflowTag("fix-candidate"), tag])).toBe(id);
    expect(findingIdFromTags([securityWorkflowTag("fix-candidate")])).toBeNull();
    // Verify and Fix open templates that take a finding.
    for (const templateId of Object.values(FINDING_WORKFLOW_TEMPLATE_IDS))
      expect(
        SECURITY_WORKFLOW_TEMPLATES.find((template) => template.id === templateId)?.inputs,
      ).toContainEqual(expect.objectContaining({ name: "finding", required: true }));

    const finding = {
      id,
      severity: "high" as const,
      title: "Missing ownership check",
      description: "Any signed-in user can read another tenant's document.",
      evidence: [
        {
          kind: "source" as const,
          path: "api/documents.ts",
          startLine: 42,
          endLine: 44,
          snippet: "return db.get(id)",
        },
      ],
      suggestedFix: "Compare the owner with the session user.",
    };
    expect(renderFindingInput(finding)).toBe(
      [
        `Finding ${id} (high): Missing ownership check`,
        "Any signed-in user can read another tenant's document.",
        "Evidence: api/documents.ts:42-44\nreturn db.get(id)",
        "Suggested fix:\nCompare the owner with the session user.",
      ].join("\n\n"),
    );
    expect(renderFindingInput({ ...finding, suggestedFix: " " })).not.toContain("Suggested fix");
    // A finding larger than one input is cut, and says where the rest is.
    const large = renderFindingInput({ ...finding, description: "x".repeat(40_000) });
    expect(decodeInputs({ finding: large })).toEqual({
      finding: large,
    });
    expect(large).toHaveLength(32_000);
    expect(large.endsWith(`get_finding, id ${id}.]`)).toBe(true);
  });
});
