/**
 * ipcSecurity.ts - IPC Sender & Frame Security Validation
 * Ensures IPC invocations originate strictly from the authenticated top-level main frame
 * and match trusted application URLs, rejecting any iframes, subframes, or foreign origins.
 */

export interface SenderFrameLike {
  url?: string;
  parent?: any;
}

export interface ValidationResult {
  trusted: boolean;
  reason?: string;
}

/**
 * Validates that an incoming IPC invocation originates from the expected main window
 * and specifically from the top-level main frame (rejecting any child frames or iframes),
 * and verifies that the frame URL matches the expected development or production location.
 */
export function isTrustedSenderFrame(
  senderWebContents: any,
  targetWebContents: any,
  senderFrame: SenderFrameLike | null | undefined,
  targetMainFrame: any,
  devUrl?: string
): ValidationResult {
  if (!targetWebContents || senderWebContents !== targetWebContents) {
    return { trusted: false, reason: 'caller is not the authenticated application window' };
  }

  if (!senderFrame) {
    return { trusted: false, reason: 'missing sender frame' };
  }

  // Reject any iframe or subframe (top-level frame must have parent === null and match mainFrame)
  if (senderFrame.parent !== null || senderFrame !== targetMainFrame) {
    return { trusted: false, reason: 'child frame, subframe, or iframe invocation rejected' };
  }

  const frameUrl = senderFrame.url || '';

  let isTrustedUrl = false;
  if (devUrl) {
    try {
      const devOrigin = new URL(devUrl).origin;
      const frameOrigin = new URL(frameUrl).origin;
      isTrustedUrl = frameOrigin === devOrigin;
    } catch {
      isTrustedUrl = frameUrl.startsWith(devUrl);
    }
  } else {
    // In production, require file:// protocol pointing to application index.html
    isTrustedUrl =
      frameUrl.startsWith('file://') &&
      (frameUrl.endsWith('index.html') || frameUrl.includes('/dist/index.html'));
  }

  if (!isTrustedUrl) {
    return { trusted: false, reason: `untrusted frame origin URL (${frameUrl})` };
  }

  return { trusted: true };
}
