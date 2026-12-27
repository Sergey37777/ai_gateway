import { formatGb, type Memory } from "./fit";

interface Props {
  memory: Memory;
  /** Веса и буферы модели, байт; без модели полоса показывает только бюджет. */
  model?: number;
  context?: number;
}

/** Видеопамять полосой: система, запас под Whisper, веса, контекст, остаток. */
export function MemoryBar({ memory, model = 0, context = 0 }: Props) {
  const used = memory.system + memory.whisper + model + context;
  const scale = Math.max(memory.total, used, 1);
  const free = Math.max(memory.total - used, 0);
  const parts = [
    { id: "system", label: "система", bytes: memory.system },
    { id: "whisper", label: "распознавание", bytes: memory.whisper },
    { id: "model", label: "модель", bytes: model },
    { id: "context", label: "контекст", bytes: context },
  ].filter((part) => part.bytes > 0);
  const over = used > memory.total;
  const text = [
    ...parts.map((part) => `${part.label} ${formatGb(part.bytes)}`),
    over ? `не хватает ${formatGb(used - memory.total)}` : `свободно ${formatGb(free)}`,
  ];
  return (
    <div className="vram">
      <div className={over ? "vram-bar vram-over" : "vram-bar"} aria-hidden="true">
        {parts.map((part) => (
          <span
            key={part.id}
            className={`vram-part vram-${part.id}`}
            style={{ width: `${String((part.bytes / scale) * 100)}%` }}
          />
        ))}
        {over && (
          <span
            className="vram-limit"
            style={{ left: `${String((memory.total / scale) * 100)}%` }}
          />
        )}
      </div>
      <ul className="vram-legend">
        {text.map((line, index) => (
          <li key={line} className={`vram-key vram-key-${parts[index]?.id ?? "rest"}`}>
            {line}
          </li>
        ))}
      </ul>
    </div>
  );
}
