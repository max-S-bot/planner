type Child = Node | string | number | null | undefined | false | Child[];
type Attrs = Record<string, unknown>;

/** Tiny element builder: h('div', {class: 'x', onclick: fn}, 'text', child). */
export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs?: Attrs | null, ...kids: Child[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (k === 'class') e.className = String(v);
    else if (k.startsWith('on') && typeof v === 'function') e.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'checked' || k === 'disabled' || k === 'selected' || k === 'draggable' || k === 'open') (e as unknown as Record<string, boolean>)[k] = !!v;
    else if (k === 'value') (e as unknown as { value: string }).value = String(v);
    else if (v != null && v !== false) e.setAttribute(k, String(v));
  }
  const add = (k: Child): void => {
    if (k == null || k === false) return;
    if (Array.isArray(k)) k.forEach(add);
    else e.append(typeof k === 'object' ? k : document.createTextNode(String(k)));
  };
  kids.forEach(add);
  return e;
}

export const $ = (id: string) => document.getElementById(id)!;
