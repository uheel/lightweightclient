/** 设备属性页左侧分组导航 */
export function PropertyNav({
  groups,
  group,
  changedIn,
  onPick,
}: {
  groups: { value: string; label: string }[];
  group?: string;
  changedIn: (code: string) => number;
  onPick: (g: string) => void;
}) {
  return (
    <nav className="pp-nav" aria-label="属性分组">
      {groups.map((g) => (
        <button
          key={g.value}
          type="button"
          className={g.value === group ? "on" : undefined}
          aria-current={g.value === group ? "true" : undefined}
          onClick={() => onPick(g.value)}
        >
          {g.label}
          {changedIn(g.value) > 0 && <b title={`改了 ${changedIn(g.value)} 项`}>{changedIn(g.value)}</b>}
        </button>
      ))}
    </nav>
  );
}
