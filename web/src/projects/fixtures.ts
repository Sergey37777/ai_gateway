import type { Project, ProjectMaterial } from "../api/projects";

export function project(change: Partial<Project> = {}): Project {
  return {
    id: "p1",
    name: "Сайт",
    hint: "",
    instructions: "",
    model: null,
    created_at: "2026-12-30T10:00:00Z",
    items: [],
    ...change,
  };
}

export function material(change: Partial<ProjectMaterial> = {}): ProjectMaterial {
  return {
    kind: "document",
    id: "d1",
    title: "План",
    created_at: "2026-12-30T10:00:00Z",
    answer: false,
    ...change,
  };
}
