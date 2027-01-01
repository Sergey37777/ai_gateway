import type { KnowledgePage, KnowledgeProposal } from "../api/knowledge";

export function page(change: Partial<KnowledgePage> = {}): KnowledgePage {
  return {
    id: "k1",
    title: "Docker из SSH",
    sections: { problem: "Не видит вход", solution: "Задать DOCKER_CONFIG" },
    text: "# Docker из SSH\n\n## Проблема\n\nНе видит вход\n\n## Решение\n\nЗадать DOCKER_CONFIG\n",
    revision: 1,
    project: null,
    searchable: true,
    created_at: "2027-01-01T10:00:00Z",
    updated_at: "2027-01-01T10:00:00Z",
    versions: [
      { revision: 1, author: "Claude Opus 5.6", reason: "", created_at: "2027-01-01T10:00:00Z" },
    ],
    ...change,
  };
}

export function proposal(change: Partial<KnowledgeProposal> = {}): KnowledgeProposal {
  const { title, sections, text } = page();
  return {
    id: "n1",
    page: null,
    base_revision: null,
    title,
    sections,
    text,
    author: "Claude Opus 5.6, Claude Code",
    reason: "",
    created_at: "2027-01-01T10:00:00Z",
    similar: [],
    warnings: [],
    ...change,
  };
}
