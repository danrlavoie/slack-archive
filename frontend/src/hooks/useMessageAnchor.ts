import { useEffect } from 'react';
import { useParams } from 'react-router-dom';

export function useMessageAnchor(isLoading: boolean) {
  const { messageTs } = useParams();

  useEffect(() => {
    if (isLoading || !messageTs) return;

    // A cleanup function returned from *inside* a setTimeout callback is
    // silently discarded by the browser — both timers must be tracked
    // here so the effect cleanup can actually cancel them.
    const timers: ReturnType<typeof setTimeout>[] = [];

    // Small delay to ensure DOM has rendered after data load
    timers.push(
      setTimeout(() => {
        const el = document.getElementById(messageTs);
        if (!el) return;

        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        el.classList.add('message-highlight');

        // Remove highlight after animation completes
        timers.push(
          setTimeout(() => {
            el.classList.remove('message-highlight');
          }, 2000)
        );
      }, 100)
    );

    return () => timers.forEach(clearTimeout);
  }, [isLoading, messageTs]);
}
