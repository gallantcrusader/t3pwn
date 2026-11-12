import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";
import { SecurityWorkflowTemplate, ThreadTag } from "@t3tools/contracts";
import {
  SECURITY_WORKFLOW_TEMPLATES,
  renderSecurityWorkflow,
  securityWorkflowTag,
  securityWorkflowTemplateIdFromTags,
} from "./securityWorkflows.ts";

const decodeTemplate = Schema.decodeSync(SecurityWorkflowTemplate);
const decodeThreadTag = Schema.decodeSync(ThreadTag);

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
});
