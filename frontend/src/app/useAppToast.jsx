import React, { useState, useRef, useCallback, useEffect } from 'react';
import { Toast } from '../ui';

/** One short confirmation at a time, named after the action that caused it. */
export function useAppToast() {
  const [appToast, setAppToast] = useState(null); // { type, message }
  const appToastTimer = useRef(null);
  // action: optional { label, onClick } shown as a button; such toasts stay longer
  const showAppToast = useCallback((message, type = 'success', action = null) => {
    setAppToast({ message, type, action });
    clearTimeout(appToastTimer.current);
    appToastTimer.current = setTimeout(() => setAppToast(null), action ? 8000 : 3500);
  }, []);
  useEffect(() => () => clearTimeout(appToastTimer.current), []);
  return { appToast, setAppToast, showAppToast };
}

/** The toast itself; an action button dismisses it, then runs. */
export function AppToast({ toast, onDismiss }) {
  if (!toast) return null;
  return (
    <Toast type={toast.type}>
      {toast.action ? (
        <>
          {toast.message}{' '}
          <button
            type="button"
            className="ui-toast__action"
            onClick={() => { const { onClick } = toast.action; onDismiss(); onClick(); }}
          >
            {toast.action.label}
          </button>
        </>
      ) : toast.message}
    </Toast>
  );
}
