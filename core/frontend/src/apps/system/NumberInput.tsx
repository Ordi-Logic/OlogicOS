import { inputClass } from '../../components/ui';

export function NumberInput({ value, min, max, step = 1, onChange, label }: { value: number; min: number; max: number; step?: number; onChange: (n: number) => void; label: string }) {
  const bad = !Number.isInteger(value) || value < min || value > max;
  return <input type="number" aria-label={label} aria-invalid={bad} className={`${inputClass} ${bad ? '!border-hud-danger' : ''}`} value={Number.isFinite(value) ? value : ''} min={min} max={max} step={step} onChange={(e) => onChange(e.target.valueAsNumber)} />;
}
export const inRange = (v: number, min: number, max: number) => Number.isInteger(v) && v >= min && v <= max;
