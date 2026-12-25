// A list of known models, with a way to type any other name.
import { useState } from "react";

const OTHER = "\u0000other";

interface Props {
  id: string;
  dataKey: string;
  /** The model in use, or the one chosen so far. */
  value: string;
  options: string[];
  disabled?: boolean;
  /**
   * With `onCommit`, a typed name is saved with a button or Return, and stays in
   * the field until it is accepted. Without it, `onChange` follows the typing.
   */
  onChange?: (model: string) => void;
  onCommit?: (model: string) => Promise<boolean>;
}

export function ModelPicker({ id, dataKey, value, options, disabled, onChange, onCommit }: Props) {
  const [typed, setTyped] = useState<string | null>(null);
  const known = value && !options.includes(value) ? [value, ...options] : options;
  const typing = typed !== null || !known.length;
  const text = onCommit ? typed ?? "" : value;

  const commit = async () => {
    const name = (typed ?? "").trim();
    if (!name || name === value) return setTyped(null);
    if (await onCommit!(name)) setTyped(null);
  };
  const back = () => {
    setTyped(null);
    setTimeout(() => document.getElementById(id)?.focus());
  };

  if (!typing) {
    return (
      <div className="pick">
        <select id={id} data-key={dataKey} value={value} disabled={disabled} onChange={(e) => {
          const chosen = e.target.value;
          if (chosen === OTHER) {
            setTyped("");
            if (!onCommit) onChange?.("");
            setTimeout(() => document.getElementById(id)?.focus());
          } else if (onCommit) void onCommit(chosen);
          else onChange?.(chosen);
        }}>
          {!value && <option value="">Pick a model</option>}
          {known.map((name) => <option key={name} value={name}>{name}</option>)}
          <option value={OTHER}>Type another name…</option>
        </select>
      </div>
    );
  }
  return (
    <div className="pick">
      <input id={id} data-key={dataKey} type="text" value={text} disabled={disabled} spellCheck={false} autoComplete="off"
        autoCapitalize="off" placeholder="Model name"
        onChange={(e) => { setTyped(e.target.value); if (!onCommit) onChange?.(e.target.value); }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && onCommit) {
            e.preventDefault();
            void commit();
          } else if (e.key === "Escape" && known.length) {
            e.preventDefault();
            back();
            if (!onCommit) onChange?.("");
          }
        }} />
      {onCommit && (
        <button type="button" className="btn" data-key={`${dataKey}-save`} disabled={disabled} onClick={() => void commit()}>Save</button>
      )}
      {known.length > 0 && (
        <button type="button" className="btn quiet" data-key={`${dataKey}-list`} disabled={disabled}
          onClick={() => { back(); if (!onCommit) onChange?.(""); }}>List</button>
      )}
    </div>
  );
}
