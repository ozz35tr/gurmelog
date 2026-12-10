import { useCallback, useEffect, useRef, useState } from 'react';

interface UseSheetPullToDismissOptions {
  onClose: () => void;
  disabled?: boolean;
  /** Maximum viewport width where mouse dragging is enabled (for mobile/sheet views). */
  mouseBreakpointPx?: number;
  /** If true, even touch dragging is restricted to viewports narrower than `mouseBreakpointPx` (e.g. when desktop `>= lg` renders a side drawer instead of a bottom sheet). */
  restrictTouchToBreakpoint?: boolean;
}

function hasScrolledInnerContainer(target: EventTarget | null, boundary: HTMLElement): boolean {
  let el: Element | null = target instanceof Element ? target : null;
  while (el && el !== boundary) {
    if (el instanceof HTMLElement && el.scrollTop > 1) {
      const style = window.getComputedStyle(el);
      if (style.overflowY === 'auto' || style.overflowY === 'scroll') {
        return true;
      }
    }
    el = el.parentElement;
  }
  return false;
}

export function useSheetPullToDismiss({
  onClose,
  disabled = false,
  mouseBreakpointPx = 640,
  restrictTouchToBreakpoint = false,
}: UseSheetPullToDismissOptions) {
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const [headerNode, setHeaderNode] = useState<HTMLElement | null>(null);
  const [scrollNode, setScrollNode] = useState<HTMLElement | null>(null);

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;

  const closingTimerRef = useRef<number | null>(null);
  const lastTouchTimeRef = useRef(0);

  const headerRef = useCallback((node: HTMLElement | null) => {
    setHeaderNode(node);
  }, []);

  const contentScrollRef = useCallback((node: HTMLElement | null) => {
    setScrollNode(node);
  }, []);

  useEffect(() => {
    return () => {
      if (closingTimerRef.current !== null) {
        window.clearTimeout(closingTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!headerNode && !scrollNode) return;

    if (closingTimerRef.current !== null) {
      window.clearTimeout(closingTimerRef.current);
      closingTimerRef.current = null;
    }

    let active = false;
    let mode: 'header' | 'scroll' = 'header';
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let dragOriginY = 0;
    let currentY = 0;
    let lastTime = 0;
    let velocityY = 0;
    let activeTouchId: number | null = null;
    let isMouse = false;

    const resetVisuals = (animate: boolean) => {
      if (sheetRef.current) {
        sheetRef.current.style.transition = animate
          ? 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)'
          : '';
        sheetRef.current.style.transform = animate ? 'translate3d(0, 0, 0)' : '';
      }
      if (backdropRef.current) {
        backdropRef.current.style.transition = animate ? 'opacity 220ms ease-out' : '';
        backdropRef.current.style.opacity = animate ? '1' : '';
      }
    };

    const applyDragOffset = (deltaY: number) => {
      const clamped = Math.max(0, deltaY);
      const now = performance.now();
      const dt = now - lastTime;
      if (dt >= 4) {
        const instVelocity = (clamped - currentY) / dt;
        velocityY = velocityY * 0.4 + instVelocity * 0.6;
        lastTime = now;
      }
      currentY = clamped;

      if (sheetRef.current) {
        sheetRef.current.style.transition = 'none';
        sheetRef.current.style.transform = `translate3d(0, ${clamped}px, 0)`;
      }
      if (backdropRef.current) {
        const sheetHeight = sheetRef.current?.offsetHeight || 520;
        const progress = Math.min(1, clamped / sheetHeight);
        backdropRef.current.style.transition = 'none';
        backdropRef.current.style.opacity = String(Math.max(0.15, 1 - progress * 0.85));
      }
    };

    const endGesture = (cancelled: boolean) => {
      if (!active) return;
      const wasDragging = dragging;
      const finalY = currentY;
      const finalVelocity = velocityY;

      active = false;
      dragging = false;
      activeTouchId = null;
      isMouse = false;

      if (!wasDragging) return;

      const sheetHeight = sheetRef.current?.offsetHeight || 520;
      const dismissThreshold = Math.min(130, Math.max(72, sheetHeight * 0.2));
      const shouldClose =
        !cancelled &&
        !disabledRef.current &&
        (finalY >= dismissThreshold || (finalY > 24 && finalVelocity > 0.35));

      if (shouldClose) {
        if (sheetRef.current) {
          sheetRef.current.style.transition = 'transform 190ms cubic-bezier(0.22, 1, 0.36, 1)';
          sheetRef.current.style.transform = 'translate3d(0, 100%, 0)';
        }
        if (backdropRef.current) {
          backdropRef.current.style.transition = 'opacity 190ms ease-out';
          backdropRef.current.style.opacity = '0';
        }
        closingTimerRef.current = window.setTimeout(() => {
          closingTimerRef.current = null;
          onCloseRef.current();
        }, 180);
        return;
      }

      resetVisuals(true);
    };

    const isInteractiveTarget = (target: EventTarget | null) => {
      const el = target instanceof Element ? target : null;
      return Boolean(el?.closest('button, a, input, textarea, select, [data-no-sheet-drag]'));
    };

    const canStartTouch = () => {
      if (disabledRef.current || closingTimerRef.current !== null) return false;
      if (
        restrictTouchToBreakpoint &&
        typeof window !== 'undefined' &&
        window.innerWidth >= mouseBreakpointPx
      ) {
        return false;
      }
      return true;
    };

    const beginDragSession = (
      clientX: number,
      clientY: number,
      nextMode: 'header' | 'scroll',
      touchId: number | null,
      mouse: boolean
    ) => {
      active = true;
      mode = nextMode;
      dragging = nextMode === 'header';
      startX = clientX;
      startY = clientY;
      dragOriginY = clientY;
      currentY = 0;
      lastTime = performance.now();
      velocityY = 0;
      activeTouchId = touchId;
      isMouse = mouse;

      if (dragging) {
        if (sheetRef.current) sheetRef.current.style.transition = 'none';
        if (backdropRef.current) backdropRef.current.style.transition = 'none';
      }
    };

    const onHeaderTouchStart = (e: TouchEvent) => {
      lastTouchTimeRef.current = Date.now();
      if (!canStartTouch() || e.touches.length !== 1) return;
      if (isInteractiveTarget(e.target)) return;
      const t = e.touches[0];
      beginDragSession(t.clientX, t.clientY, 'header', t.identifier, false);
    };

    const onScrollTouchStart = (e: TouchEvent) => {
      lastTouchTimeRef.current = Date.now();
      if (!canStartTouch() || e.touches.length !== 1 || !scrollNode) return;
      if (scrollNode.scrollTop > 1) return;
      if (isInteractiveTarget(e.target)) return;
      if (hasScrolledInnerContainer(e.target, scrollNode)) return;
      const t = e.touches[0];
      beginDragSession(t.clientX, t.clientY, 'scroll', t.identifier, false);
    };

    const onWindowTouchMove = (e: TouchEvent) => {
      if (!active || isMouse || activeTouchId === null) return;

      let touch: Touch | undefined;
      for (let i = 0; i < e.touches.length; i += 1) {
        if (e.touches[i].identifier === activeTouchId) {
          touch = e.touches[i];
          break;
        }
      }
      if (!touch) return;

      const dx = touch.clientX - startX;
      const dy = touch.clientY - startY;

      if (!dragging) {
        if (mode === 'scroll') {
          if (scrollNode && scrollNode.scrollTop > 1) {
            active = false;
            return;
          }
          if (dy < -5 || Math.abs(dx) > Math.abs(dy) + 4) {
            active = false;
            return;
          }
          if (dy > 8) {
            dragging = true;
            dragOriginY = touch.clientY;
            lastTime = performance.now();
          } else {
            return;
          }
        }
      }

      if (dragging) {
        if (e.cancelable) {
          e.preventDefault();
        }
        applyDragOffset(touch.clientY - dragOriginY);
      }
    };

    const onWindowTouchEnd = (e: TouchEvent) => {
      if (!active || isMouse) return;
      if (activeTouchId !== null) {
        let stillActive = false;
        for (let i = 0; i < e.touches.length; i += 1) {
          if (e.touches[i].identifier === activeTouchId) {
            stillActive = true;
            break;
          }
        }
        if (stillActive) return;
      }
      endGesture(false);
    };

    const onWindowTouchCancel = () => {
      if (!active || isMouse) return;
      // If user already dragged noticeably downward before OS interrupted, let threshold decide
      endGesture(currentY < 60);
    };

    const onHeaderMouseDown = (e: MouseEvent) => {
      if (Date.now() - lastTouchTimeRef.current < 800) return;
      if (disabledRef.current || closingTimerRef.current !== null) return;
      if (e.button !== 0) return;
      if (typeof window !== 'undefined' && window.innerWidth >= mouseBreakpointPx) return;
      if (isInteractiveTarget(e.target)) return;
      beginDragSession(e.clientX, e.clientY, 'header', null, true);
    };

    const onWindowMouseMove = (e: MouseEvent) => {
      if (!active || !isMouse) return;
      applyDragOffset(e.clientY - dragOriginY);
    };

    const onWindowMouseUp = () => {
      if (!active || !isMouse) return;
      endGesture(false);
    };

    headerNode?.addEventListener('touchstart', onHeaderTouchStart, { passive: true });
    headerNode?.addEventListener('mousedown', onHeaderMouseDown);
    scrollNode?.addEventListener('touchstart', onScrollTouchStart, { passive: true });

    window.addEventListener('touchmove', onWindowTouchMove, { passive: false });
    window.addEventListener('touchend', onWindowTouchEnd, { passive: true });
    window.addEventListener('touchcancel', onWindowTouchCancel, { passive: true });
    window.addEventListener('mousemove', onWindowMouseMove);
    window.addEventListener('mouseup', onWindowMouseUp);

    return () => {
      headerNode?.removeEventListener('touchstart', onHeaderTouchStart);
      headerNode?.removeEventListener('mousedown', onHeaderMouseDown);
      scrollNode?.removeEventListener('touchstart', onScrollTouchStart);

      window.removeEventListener('touchmove', onWindowTouchMove);
      window.removeEventListener('touchend', onWindowTouchEnd);
      window.removeEventListener('touchcancel', onWindowTouchCancel);
      window.removeEventListener('mousemove', onWindowMouseMove);
      window.removeEventListener('mouseup', onWindowMouseUp);
    };
  }, [headerNode, scrollNode, mouseBreakpointPx, restrictTouchToBreakpoint]);

  return {
    backdropRef,
    sheetRef,
    headerRef,
    contentScrollRef,
  };
}
