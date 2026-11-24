import { Construction } from 'lucide-react';

type Props = { phase: 1 | 2 | 3; title: string; items: string[] };

/** Empty-state card for screens that are built in a later phase. */
export function Placeholder({ phase, title, items }: Props) {
  return (
    <section className="card flex flex-col gap-3 p-5">
      <div className="flex items-center gap-2">
        <Construction size={16} className="text-primary" aria-hidden="true" />
        <span className="label text-primary">Coming in phase {phase}</span>
      </div>
      <h2 className="m-0 font-display text-[22px] font-semibold leading-tight">{title}</h2>
      <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-sm text-ink-2">
        {items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    </section>
  );
}
