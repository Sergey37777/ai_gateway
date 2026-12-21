/** Выбор числа спикеров: «авто» (`null`) или 2…8. */

const SPEAKER_COUNTS = [2, 3, 4, 5, 6, 7, 8] as const;

interface Props {
  id: string;
  value: number | null;
  disabled?: boolean;
  onChange: (value: number | null) => void;
}

export function SpeakerCount({ id, value, disabled = false, onChange }: Props) {
  return (
    <select
      id={id}
      value={value === null ? "" : String(value)}
      disabled={disabled}
      onChange={(event) => {
        onChange(event.target.value === "" ? null : Number(event.target.value));
      }}
    >
      <option value="">авто</option>
      {SPEAKER_COUNTS.map((n) => (
        <option key={n} value={String(n)}>
          {n}
        </option>
      ))}
    </select>
  );
}
