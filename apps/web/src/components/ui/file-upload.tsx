import { UPLOAD_PURPOSES, type UploadPurpose } from '@adspherio/shared';
import { FileUp, RotateCcw, X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type DragEvent } from 'react';

import { uploadFile, type ConfirmResponse } from '@/lib/upload';
import { cn } from '@/lib/utils';

import { Button } from './button';

export interface UploadedFile extends ConfirmResponse {
  name: string;
  size: number;
  mime: string;
}

type State =
  | { step: 'idle' }
  | { step: 'uploading'; file: File; progress: number }
  | { step: 'done'; file: File; result: UploadedFile }
  | { step: 'error'; file?: File; message: string };

export interface FileUploadProps {
  purpose: UploadPurpose;
  onUploaded: (file: UploadedFile) => void;
  onCleared?: () => void;
  /** Extra check before upload (for example exact banner size); return an error message or null. */
  validate?: (file: File) => Promise<string | null> | string | null;
  label?: string;
  hint?: string;
  disabled?: boolean;
  className?: string;
  /** Id of a field error or hint outside the box, read out with the file input. */
  describedBy?: string;
}

const kb = (bytes: number) =>
  bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.ceil(bytes / 1024)} KB`;

/**
 * Drag-and-drop upload (UI-04): checks type and size first, shows progress, a preview for images
 * and videos, and readable errors with "try again".
 */
export function FileUpload({
  purpose,
  onUploaded,
  onCleared,
  validate,
  label = 'Drop a file here, or click to choose',
  hint,
  disabled,
  className,
  describedBy,
}: FileUploadProps) {
  const rule = UPLOAD_PURPOSES[purpose];
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [state, setState] = useState<State>({ step: 'idle' });
  const [dragging, setDragging] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);
  useEffect(
    () => () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    },
    [previewUrl],
  );

  async function start(file: File) {
    if (!(rule.allowedMimeTypes as readonly string[]).includes(file.type)) {
      setState({
        step: 'error',
        file,
        message: `This file type is not allowed. Use ${rule.allowedMimeTypes.map((mime) => mime.split('/')[1]?.toUpperCase()).join(', ')}.`,
      });
      return;
    }
    if (file.size > rule.maxBytes) {
      setState({
        step: 'error',
        file,
        message: `The file is too big (${kb(file.size)}). The limit is ${kb(rule.maxBytes)}.`,
      });
      return;
    }
    const custom = await validate?.(file);
    if (custom) {
      setState({ step: 'error', file, message: custom });
      return;
    }
    setPreviewUrl(
      file.type.startsWith('image/') || file.type.startsWith('video/')
        ? URL.createObjectURL(file)
        : null,
    );
    abortRef.current = new AbortController();
    setState({ step: 'uploading', file, progress: 0 });
    try {
      const result = await uploadFile(
        file,
        purpose,
        (progress) => setState({ step: 'uploading', file, progress }),
        abortRef.current.signal,
      );
      const uploaded = { ...result, name: file.name, size: file.size, mime: file.type };
      setState({ step: 'done', file, result: uploaded });
      onUploaded(uploaded);
    } catch (error) {
      setState({
        step: 'error',
        file,
        message: error instanceof Error ? error.message : 'Upload failed',
      });
    }
  }

  function clear() {
    abortRef.current?.abort();
    setState({ step: 'idle' });
    setPreviewUrl(null);
    if (inputRef.current) inputRef.current.value = '';
    onCleared?.();
  }

  function onDrop(event: DragEvent) {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files[0];
    if (file && !disabled) void start(file);
  }

  const busy = state.step === 'uploading';
  return (
    <div className={cn('space-y-2', className)}>
      <label
        htmlFor={inputId}
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={cn(
          'flex cursor-pointer flex-col items-center justify-center gap-2 rounded-card border-2 border-dashed bg-card px-6 py-8 text-center transition-colors',
          dragging ? 'border-primary bg-brand-light-blue' : 'border-input hover:border-primary/60',
          (disabled || busy) && 'pointer-events-none opacity-60',
          state.step === 'error' && 'border-destructive/60',
        )}
      >
        <FileUp className="size-6 text-brand-blue" />
        <span className="text-sm font-medium text-brand-navy">{label}</span>
        <span className="text-xs text-muted-foreground">
          {hint ?? `Up to ${kb(rule.maxBytes)}`}
        </span>
        <input
          ref={inputRef}
          id={inputId}
          type="file"
          className="sr-only"
          accept={rule.allowedMimeTypes.join(',')}
          aria-describedby={
            [describedBy, state.step === 'error' ? `${inputId}-error` : null]
              .filter(Boolean)
              .join(' ') || undefined
          }
          disabled={disabled || busy}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void start(file);
          }}
        />
      </label>

      {state.step === 'uploading' ? (
        <div className="space-y-1" aria-live="polite">
          <div className="flex justify-between text-xs text-muted-foreground">
            <span className="truncate">{state.file.name}</span>
            <span>{state.progress}%</span>
          </div>
          <div
            className="h-2 overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-valuenow={state.progress}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <div
              className="h-full bg-primary transition-[width]"
              style={{ width: `${state.progress}%` }}
            />
          </div>
          <Button type="button" variant="ghost" size="sm" onClick={clear}>
            Cancel
          </Button>
        </div>
      ) : null}

      {state.step === 'error' ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 rounded-control bg-error/10 px-3 py-2 text-sm text-error"
        >
          <span id={`${inputId}-error`}>{state.message}</span>
          {state.file ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => state.file && void start(state.file)}
            >
              <RotateCcw /> Try again
            </Button>
          ) : null}
        </div>
      ) : null}

      {state.step === 'done' ? (
        <div className="flex items-center gap-3 rounded-control border bg-card p-2">
          {previewUrl && state.file.type.startsWith('image/') ? (
            <img
              src={previewUrl}
              alt="Preview"
              className="size-14 rounded-md border object-contain"
            />
          ) : null}
          {previewUrl && state.file.type.startsWith('video/') ? (
            <video src={previewUrl} className="h-14 rounded-md border" muted />
          ) : null}
          <div className="min-w-0 flex-1 text-sm">
            <p className="truncate font-medium">{state.file.name}</p>
            <p className="text-xs text-muted-foreground">{kb(state.file.size)} · uploaded</p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Remove file"
            onClick={clear}
          >
            <X />
          </Button>
        </div>
      ) : null}
    </div>
  );
}
