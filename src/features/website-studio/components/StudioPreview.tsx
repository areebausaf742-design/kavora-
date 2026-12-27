'use client';

import { useEffect, useMemo, useRef } from 'react';
import { buildInteractiveStudioPreviewDocument, buildStudioPreviewDocument } from '../model';
import {
  applyStudioStorageRequest,
  parseStudioStorageRequest,
  STUDIO_STORAGE_RESULT_TYPE,
} from '../storage-bridge';
import type { StudioDevice, WebsiteProject } from '../types';

interface StudioPreviewProps {
  project: WebsiteProject;
  device: StudioDevice;
  /** Run the project's own JavaScript in the sandboxed frame (no network). */
  interactive?: boolean;
  nonce?: string;
  /**
   * Live WebContainer dev-server URL. When set (dev projects only), the
   * preview shows the real running server instead of the static document.
   */
  serverUrl?: string | null;
}

/** A sandboxed, opaque-origin document for previewing the project. */
export function StudioPreview({
  project,
  device,
  interactive = false,
  nonce,
  serverUrl = null,
}: StudioPreviewProps) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const document = useMemo(
    () =>
      interactive
        ? buildInteractiveStudioPreviewDocument(project)
        : buildStudioPreviewDocument(project, false, nonce),
    [project, interactive, nonce],
  );

  // Host storage bridge: the interactive preview is an opaque origin (its
  // own localStorage throws), so app state is persisted here, namespaced by
  // project id. Only messages from this frame, and only validated requests.
  useEffect(() => {
    if (!interactive) return;
    const receiveStorage = (event: MessageEvent) => {
      if (event.source !== frameRef.current?.contentWindow) return;
      const request = parseStudioStorageRequest(event.data);
      if (!request) return;
      let result;
      try {
        result = applyStudioStorageRequest(window.localStorage, project.id, request);
      } catch {
        result = applyStudioStorageRequest(
          { getItem: () => null, setItem: () => undefined, removeItem: () => undefined },
          project.id,
          request,
        );
        result = { ...result, ok: false };
      }
      frameRef.current?.contentWindow?.postMessage(
        { ...result, type: STUDIO_STORAGE_RESULT_TYPE },
        '*',
      );
    };
    window.addEventListener('message', receiveStorage);
    return () => window.removeEventListener('message', receiveStorage);
  }, [interactive, project.id]);

  if (serverUrl) {
    return (
      <div
        className={`studio-preview-stage studio-preview-device-${device}`}
        data-studio-preview={device}
      >
        <iframe
          className="studio-preview-frame"
          title={`${project.name} live dev server preview`}
          referrerPolicy="no-referrer"
          src={serverUrl}
        />
      </div>
    );
  }

  return (
    <div
      className={`studio-preview-stage studio-preview-device-${device}`}
      data-studio-preview={device}
    >
      <iframe
        ref={frameRef}
        className="studio-preview-frame"
        title={`${project.name} ${interactive ? 'interactive website preview' : 'isolated website preview'}`}
        sandbox={interactive ? 'allow-scripts' : ''}
        referrerPolicy="no-referrer"
        srcDoc={document}
      />
    </div>
  );
}
