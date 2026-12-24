import type Database from "better-sqlite3";
import { runImmediateTransaction } from "../db/connection.ts";
import { badRequest, notFound } from "../domain/errors.ts";
import { assertValidOpaqueId, assertValidTitle, createOpaqueId } from "../domain/ids.ts";
import { createManuscriptRepository } from "../repositories/manuscript-repository.ts";

export type PromptDefaultMode = "strict_pov" | "reader_safe" | "author_planning";
export type PromptTargetOutput = "inline_diff" | "critique_drawer" | "snippet";

export interface PromptTemplateDto {
  id: string;
  projectId: string;
  name: string;
  defaultMode: PromptDefaultMode;
  targetOutput: PromptTargetOutput;
  systemPrompt: string;
  userTemplate: string;
  isBuiltin: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

const BUILTIN_TEMPLATES: ReadonlyArray<{
  name: string;
  defaultMode: PromptDefaultMode;
  targetOutput: PromptTargetOutput;
  systemPrompt: string;
  userTemplate: string;
}> = [
  {
    name: "Draft from Beat",
    defaultMode: "strict_pov",
    targetOutput: "inline_diff",
    systemPrompt: "Draft atmospheric, character-grounded prose matching the scene POV.",
    userTemplate: "Draft the next 2–3 paragraphs fulfilling the current beat with concrete sensory grounding.",
  },
  {
    name: "Expand Sensory Detail",
    defaultMode: "strict_pov",
    targetOutput: "inline_diff",
    systemPrompt: "Deepen physical texture, sound, and POV perception without altering plot events.",
    userTemplate: "Expand the selected passage with sharper sensory detail and physical blocking.",
  },
  {
    name: "Tighten Dialogue",
    defaultMode: "strict_pov",
    targetOutput: "inline_diff",
    systemPrompt: "Trim filler words, sharpen subtext, and preserve each speaker's cadence.",
    userTemplate: "Tighten the dialogue in this selection while keeping subtext and beat tension intact.",
  },
  {
    name: "Voice Consistency Check",
    defaultMode: "reader_safe",
    targetOutput: "critique_drawer",
    systemPrompt: "Audit POV voice, register, and anachronisms without rewriting unless asked.",
    userTemplate: "Check this scene for POV voice slips, tone shifts, or out-of-character phrasing.",
  },
  {
    name: "Developmental Scene Critique",
    defaultMode: "author_planning",
    targetOutput: "critique_drawer",
    systemPrompt: "Provide concise developmental feedback on stakes, pacing, and turning points.",
    userTemplate: "Critique the scene's opening hook, escalation, turn, and ending resonance.",
  },
  {
    name: "Character Interview",
    defaultMode: "strict_pov",
    targetOutput: "snippet",
    systemPrompt: "Answer in character strictly from what the POV character knows at this boundary.",
    userTemplate: "In character, explain what you want most right now and what you are hiding.",
  },
];

function assertMode(value: unknown): PromptDefaultMode {
  if (value !== "strict_pov" && value !== "reader_safe" && value !== "author_planning") {
    throw badRequest("defaultMode must be strict_pov, reader_safe, or author_planning.");
  }
  return value;
}

function assertTarget(value: unknown): PromptTargetOutput {
  if (value !== "inline_diff" && value !== "critique_drawer" && value !== "snippet") {
    throw badRequest("targetOutput must be inline_diff, critique_drawer, or snippet.");
  }
  return value;
}

function assertPromptText(value: unknown, field: string, max = 10_000): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string" || value.includes("\0") || value.length > max) {
    throw badRequest(`${field} must be a string up to ${max} characters.`);
  }
  return value;
}

export function createPromptTemplateService(sqlite: Database.Database) {
  const repo = createManuscriptRepository(sqlite);

  function requireProject(projectIdInput: unknown): string {
    const projectId = assertValidOpaqueId(projectIdInput, "projectId");
    if (!repo.getActiveProject(projectId)) {
      throw notFound("Project was not found.", { projectId });
    }
    return projectId;
  }

  function queryTemplates(projectId: string): PromptTemplateDto[] {
    const rows = sqlite
      .prepare(
        `SELECT id, project_id AS projectId, name, default_mode AS defaultMode, target_output AS targetOutput,
                system_prompt AS systemPrompt, user_template AS userTemplate,
                is_builtin AS isBuiltin, sort_order AS sortOrder,
                created_at AS createdAt, updated_at AS updatedAt
         FROM prompt_templates
         WHERE project_id = ?
         ORDER BY sort_order ASC, name COLLATE NOCASE ASC`,
      )
      .all(projectId) as Array<Omit<PromptTemplateDto, "isBuiltin"> & { isBuiltin: number }>;
    return rows.map((row) => ({ ...row, isBuiltin: Boolean(row.isBuiltin) }));
  }

  function ensureSeeded(projectId: string) {
    const existingCount = sqlite
      .prepare("SELECT COUNT(*) FROM prompt_templates WHERE project_id = ?")
      .pluck()
      .get(projectId) as number;
    if (existingCount > 0) return;

    runImmediateTransaction(sqlite, () => {
      const recheck = sqlite
        .prepare("SELECT COUNT(*) FROM prompt_templates WHERE project_id = ?")
        .pluck()
        .get(projectId) as number;
      if (recheck > 0) return;
      const now = new Date().toISOString();
      const stmt = sqlite.prepare(
        `INSERT INTO prompt_templates (id, project_id, name, default_mode, target_output, system_prompt, user_template, is_builtin, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      );
      BUILTIN_TEMPLATES.forEach((tpl, idx) => {
        stmt.run(
          createOpaqueId("ptp"),
          projectId,
          tpl.name,
          tpl.defaultMode,
          tpl.targetOutput,
          tpl.systemPrompt,
          tpl.userTemplate,
          idx + 1,
          now,
          now,
        );
      });
    });
  }

  return {
    list(projectIdInput: unknown): PromptTemplateDto[] {
      const projectId = requireProject(projectIdInput);
      ensureSeeded(projectId);
      return queryTemplates(projectId);
    },

    create(input: {
      projectId: unknown;
      name: unknown;
      defaultMode: unknown;
      targetOutput: unknown;
      systemPrompt?: unknown;
      userTemplate?: unknown;
    }): PromptTemplateDto {
      const projectId = requireProject(input.projectId);
      const name = assertValidTitle(input.name, "name", 120);
      const defaultMode = assertMode(input.defaultMode);
      const targetOutput = assertTarget(input.targetOutput);
      const systemPrompt = assertPromptText(input.systemPrompt, "systemPrompt");
      const userTemplate = assertPromptText(input.userTemplate, "userTemplate");
      ensureSeeded(projectId);
      return runImmediateTransaction(sqlite, () => {
        requireProject(projectId);
        const now = new Date().toISOString();
        const maxOrder = (sqlite
          .prepare("SELECT COALESCE(MAX(sort_order), 0) FROM prompt_templates WHERE project_id = ?")
          .pluck()
          .get(projectId) as number) + 1;
        const id = createOpaqueId("ptp");
        sqlite
          .prepare(
            `INSERT INTO prompt_templates (id, project_id, name, default_mode, target_output, system_prompt, user_template, is_builtin, sort_order, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
          )
          .run(id, projectId, name, defaultMode, targetOutput, systemPrompt, userTemplate, maxOrder, now, now);
        return queryTemplates(projectId).find((t) => t.id === id)!;
      });
    },

    update(input: {
      projectId: unknown;
      templateId: unknown;
      name?: unknown;
      defaultMode?: unknown;
      targetOutput?: unknown;
      systemPrompt?: unknown;
      userTemplate?: unknown;
    }): PromptTemplateDto {
      const projectId = requireProject(input.projectId);
      const templateId = assertValidOpaqueId(input.templateId, "templateId");
      const sets: string[] = ["updated_at = ?"];
      const vals: unknown[] = [new Date().toISOString()];
      if (input.name !== undefined) {
        sets.push("name = ?");
        vals.push(assertValidTitle(input.name, "name", 120));
      }
      if (input.defaultMode !== undefined) {
        sets.push("default_mode = ?");
        vals.push(assertMode(input.defaultMode));
      }
      if (input.targetOutput !== undefined) {
        sets.push("target_output = ?");
        vals.push(assertTarget(input.targetOutput));
      }
      if (input.systemPrompt !== undefined) {
        sets.push("system_prompt = ?");
        vals.push(assertPromptText(input.systemPrompt, "systemPrompt"));
      }
      if (input.userTemplate !== undefined) {
        sets.push("user_template = ?");
        vals.push(assertPromptText(input.userTemplate, "userTemplate"));
      }
      if (sets.length === 1) throw badRequest("At least one template field is required.");
      vals.push(projectId, templateId);
      return runImmediateTransaction(sqlite, () => {
        const info = sqlite
          .prepare(`UPDATE prompt_templates SET ${sets.join(", ")} WHERE project_id = ? AND id = ?`)
          .run(...vals);
        if (info.changes === 0) throw notFound("Prompt template was not found.", { templateId });
        return queryTemplates(projectId).find((t) => t.id === templateId)!;
      });
    },

    remove(projectIdInput: unknown, templateIdInput: unknown) {
      const projectId = requireProject(projectIdInput);
      const templateId = assertValidOpaqueId(templateIdInput, "templateId");
      return runImmediateTransaction(sqlite, () => {
        const info = sqlite
          .prepare("DELETE FROM prompt_templates WHERE project_id = ? AND id = ? AND is_builtin = 0")
          .run(projectId, templateId);
        if (info.changes === 0) throw notFound("Custom prompt template was not found or cannot be deleted.", { templateId });
        return { deleted: true, templateId };
      });
    },
  };
}
