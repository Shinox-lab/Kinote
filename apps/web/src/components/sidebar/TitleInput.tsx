import { useRef, useState } from 'react';
import { fileNameFrom } from '../../lib/drive.js';

/**
 * The title of a row being renamed: a text field in place of the row's name.
 * Enter saves it, Escape cancels it, and leaving the field with a name in it
 * saves it too (an empty one cancels).
 */
export function TitleInput({
  title,
  onSave,
  onCancel,
  className = 'text-sm',
  label = 'New title',
  file = false,
}: {
  /** The name the row has now. */
  title: string;
  onSave: (title: string) => void;
  onCancel: () => void;
  /** Overrides the small row size; the file screen's title uses its heading size. */
  className?: string;
  label?: string;
  /** A file: its name is marked for typing over, its ending is not, and stays when none is typed. */
  file?: boolean;
}) {
  const [value, setValue] = useState(title);
  const done = useRef(false);

  function save() {
    if (done.current) return;
    done.current = true;
    const clean = value.trim();
    if (clean === '') onCancel();
    else onSave(file ? fileNameFrom(title, clean) : clean);
  }

  return (
    <input
      autoFocus
      value={value}
      aria-label={label}
      maxLength={200}
      onFocus={(e) => {
        const dot = file ? title.lastIndexOf('.') : -1;
        if (dot > 0) e.currentTarget.setSelectionRange(0, dot);
        else e.currentTarget.select();
      }}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          save();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          done.current = true;
          onCancel();
        }
      }}
      onBlur={save}
      className={`w-full min-w-0 flex-1 rounded-md border border-line bg-page px-2 py-1 text-fg ${className}`}
    />
  );
}
