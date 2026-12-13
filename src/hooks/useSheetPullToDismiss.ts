import { useCallback, useEffect, useRef, useState } from 'react';

interface UseSheetPullToDismissOptions {
  onClose: () => void;
  disabled?: boolean;
  /** Maximum viewport width where mouse dragging is enabled (for mobile/sheet views). */
  mouseBreakpointPx?: number;
  /** If true, even touch dragging is restricted to viewports narrower than `mouseBreakpointPx` (e.g. when desktop `>= lg` renders a side drawer instead of a bottom sheet). */
  restrictTouchToBreakpoint?: boolean;
  /** Enables dragging the top handle/header up and down to resize the bottom sheet smoothly. */
  resizable?: boolean;
  /** Initial bottom-sheet height percentage (dvh) when `resizable` is enabled. */
  initialHeightDvh?: number;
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
  resizable = false,
  initialHeightDvh = 100,
}: UseSheetPullToDismissOptions) {
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const sheetRef = useRef<HTMLDivElement | null>(null);
  const [headerNode, setHeaderNode] = useState<HTMLElement | null>(null);
  const [scrollNode, setScrollNode] = useState<HTMLElement | null>(null);
  const [heightDvh, setHeightDvh] = useState<number>(initialHeightDvh);
  const [isDesktopDrawer, setIsDesktopDrawer] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= mouseBreakpointPx : false
  );

  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;

  const closingTimerRef = useRef<number | null>(null);
  const cleanupAnimTimerRef = useRef<number | null>(null);
  const lastTouchTimeRef = useRef(0);
  const lastDragEndTimeRef = useRef(0);

  const headerRef = useCallback((node: HTMLElement | null) => {
    setHeaderNode(node);
  }, []);

  const contentScrollRef = useCallback((node: HTMLElement | null) => {
    setScrollNode(node);
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mql = window.matchMedia(`(min-width: ${mouseBreakpointPx}px)`);
    const sync = () => setIsDesktopDrawer(mql.matches);
    sync();
    mql.addEventListener('change', sync);
    return () => mql.removeEventListener('change', sync);
  }, [mouseBreakpointPx]);

  useEffect(() => {
    if (isDesktopDrawer && sheetRef.current) {
      sheetRef.current.style.height = '';
      sheetRef.current.style.transform = '';
      sheetRef.current.style.transition = '';
      sheetRef.current.style.borderTopLeftRadius = '';
      sheetRef.current.style.borderTopRightRadius = '';
    }
  }, [isDesktopDrawer]);

  useEffect(() => {
    return () => {
      if (closingTimerRef.current !== null) {
        window.clearTimeout(closingTimerRef.current);
      }
      if (cleanupAnimTimerRef.current !== null) {
        window.clearTimeout(cleanupAnimTimerRef.current);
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
    let hasMoved = false;
    let startedOnResizeHandle = false;
    let startX = 0;
    let startY = 0;
    let dragOriginY = 0;
    let startSheetHeight = 0;
    let lastDesiredHeight = 0;
    let currentY = 0;
    let lastClientY = 0;
    let lastTime = 0;
    let velocityY = 0;
    let activeTouchId: number | null = null;
    let isMouse = false;

    const scheduleTransientCleanup = () => {
      if (cleanupAnimTimerRef.current !== null) {
        window.clearTimeout(cleanupAnimTimerRef.current);
      }
      cleanupAnimTimerRef.current = window.setTimeout(() => {
        cleanupAnimTimerRef.current = null;
        if (sheetRef.current) {
          sheetRef.current.style.transition = '';
          sheetRef.current.style.transform = '';
          sheetRef.current.style.borderTopLeftRadius = '';
          sheetRef.current.style.borderTopRightRadius = '';
        }
        if (backdropRef.current) {
          backdropRef.current.style.transition = '';
          backdropRef.current.style.opacity = '';
        }
      }, 240);
    };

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
      if (animate) {
        scheduleTransientCleanup();
      }
    };

    const applyResizeOffset = (clientY: number) => {
      const vh = window.innerHeight || 800;
      const minHeightPx = Math.max(240, Math.round(vh * 0.35));
      const dy = clientY - dragOriginY;
      if (Math.abs(clientY - startY) > 5) {
        hasMoved = true;
      }

      const now = performance.now();
      const dt = now - lastTime;
      if (dt >= 4) {
        const instVelocity = (clientY - lastClientY) / dt;
        velocityY = velocityY * 0.4 + instVelocity * 0.6;
        lastClientY = clientY;
        lastTime = now;
      }

      const desiredHeight = startSheetHeight - dy;
      lastDesiredHeight = desiredHeight;

      if (desiredHeight >= minHeightPx) {
        const clampedHeight = Math.min(vh, desiredHeight);
        currentY = 0;
        if (sheetRef.current) {
          const nearTop = clampedHeight >= vh - 8;
          sheetRef.current.style.transition = 'none';
          sheetRef.current.style.height = `${clampedHeight}px`;
          sheetRef.current.style.transform = 'translate3d(0, 0, 0)';
          sheetRef.current.style.borderTopLeftRadius = nearTop ? '0px' : '1.5rem';
          sheetRef.current.style.borderTopRightRadius = nearTop ? '0px' : '1.5rem';
        }
        if (backdropRef.current) {
          backdropRef.current.style.transition = 'none';
          backdropRef.current.style.opacity = '1';
        }
      } else {
        const extraDown = minHeightPx - desiredHeight;
        currentY = extraDown;
        if (sheetRef.current) {
          sheetRef.current.style.transition = 'none';
          sheetRef.current.style.height = `${minHeightPx}px`;
          sheetRef.current.style.borderTopLeftRadius = '1.5rem';
          sheetRef.current.style.borderTopRightRadius = '1.5rem';
          sheetRef.current.style.transform = `translate3d(0, ${extraDown}px, 0)`;
        }
        if (backdropRef.current) {
          const progress = Math.min(1, extraDown / minHeightPx);
          backdropRef.current.style.transition = 'none';
          backdropRef.current.style.opacity = String(Math.max(0.15, 1 - progress * 0.85));
        }
      }
    };

    const applyDragOffset = (deltaY: number) => {
      const clamped = Math.max(0, deltaY);
      if (clamped > 4) {
        hasMoved = true;
      }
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
      const gestureMode = mode;
      const didMove = hasMoved;
      const onHandle = startedOnResizeHandle;
      const finalY = currentY;
      const finalVelocity = velocityY;
      const finalDesiredHeight = lastDesiredHeight;
      const initialHeight = startSheetHeight;

      active = false;
      dragging = false;
      hasMoved = false;
      startedOnResizeHandle = false;
      activeTouchId = null;
      isMouse = false;

      if (!wasDragging) return;

      if (didMove) {
        lastDragEndTimeRef.current = Date.now();
      }

      if (resizable && gestureMode === 'header') {
        const vh = window.innerHeight || 800;
        const minHeightPx = Math.max(240, Math.round(vh * 0.35));

        if (!didMove) {
          if (!cancelled && !disabledRef.current && onHandle) {
            const nextDvh = initialHeight >= vh * 0.9 ? 60 : 100;
            if (sheetRef.current) {
              sheetRef.current.style.transition =
                'height 220ms cubic-bezier(0.22, 1, 0.36, 1), border-radius 220ms ease';
              sheetRef.current.style.height = `${nextDvh}dvh`;
              sheetRef.current.style.borderTopLeftRadius = nextDvh >= 98 ? '0px' : '1.5rem';
              sheetRef.current.style.borderTopRightRadius = nextDvh >= 98 ? '0px' : '1.5rem';
              scheduleTransientCleanup();
            }
            setHeightDvh(nextDvh);
          } else {
            resetVisuals(false);
          }
          return;
        }

        const shouldClose =
          !cancelled &&
          !disabledRef.current &&
          (finalDesiredHeight < minHeightPx - 52 ||
            (finalDesiredHeight < vh * 0.5 && finalVelocity > 0.58));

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

        const snapToFull =
          finalDesiredHeight >= vh * 0.9 ||
          (finalVelocity < -0.42 && finalDesiredHeight > initialHeight + 24);

        const nextDvh = snapToFull
          ? 100
          : Math.round(
              (Math.max(minHeightPx, Math.min(vh * 0.89, finalDesiredHeight)) / vh) * 1000
            ) / 10;

        if (sheetRef.current) {
          sheetRef.current.style.transition =
            'height 220ms cubic-bezier(0.22, 1, 0.36, 1), transform 220ms cubic-bezier(0.22, 1, 0.36, 1), border-radius 220ms ease';
          sheetRef.current.style.height = `${nextDvh}dvh`;
          sheetRef.current.style.transform = 'translate3d(0, 0, 0)';
          sheetRef.current.style.borderTopLeftRadius = nextDvh >= 98 ? '0px' : '1.5rem';
          sheetRef.current.style.borderTopRightRadius = nextDvh >= 98 ? '0px' : '1.5rem';
          scheduleTransientCleanup();
        }
        if (backdropRef.current) {
          backdropRef.current.style.transition = 'opacity 220ms ease-out';
          backdropRef.current.style.opacity = '1';
        }
        setHeightDvh(nextDvh);
        return;
      }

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
      mouse: boolean,
      target: EventTarget | null
    ) => {
      if (cleanupAnimTimerRef.current !== null) {
        window.clearTimeout(cleanupAnimTimerRef.current);
        cleanupAnimTimerRef.current = null;
      }
      active = true;
      mode = nextMode;
      dragging = nextMode === 'header';
      hasMoved = false;
      const el = target instanceof Element ? target : null;
      startedOnResizeHandle = Boolean(el?.closest('[data-resize-handle]'));
      startX = clientX;
      startY = clientY;
      dragOriginY = clientY;
      lastClientY = clientY;
      startSheetHeight = sheetRef.current?.getBoundingClientRect().height || window.innerHeight || 800;
      lastDesiredHeight = startSheetHeight;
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
      beginDragSession(t.clientX, t.clientY, 'header', t.identifier, false, e.target);
    };

    const onScrollTouchStart = (e: TouchEvent) => {
      lastTouchTimeRef.current = Date.now();
      if (!canStartTouch() || e.touches.length !== 1 || !scrollNode) return;
      if (scrollNode.scrollTop > 1) return;
      if (isInteractiveTarget(e.target)) return;
      if (hasScrolledInnerContainer(e.target, scrollNode)) return;
      const t = e.touches[0];
      beginDragSession(t.clientX, t.clientY, 'scroll', t.identifier, false, e.target);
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
            lastClientY = touch.clientY;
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
        if (resizable && mode === 'header') {
          applyResizeOffset(touch.clientY);
        } else {
          applyDragOffset(touch.clientY - dragOriginY);
        }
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
      endGesture(currentY < 60);
    };

    const onHeaderMouseDown = (e: MouseEvent) => {
      if (Date.now() - lastTouchTimeRef.current < 800) return;
      if (disabledRef.current || closingTimerRef.current !== null) return;
      if (e.button !== 0) return;
      if (typeof window !== 'undefined' && window.innerWidth >= mouseBreakpointPx) return;
      if (isInteractiveTarget(e.target)) return;
      beginDragSession(e.clientX, e.clientY, 'header', null, true, e.target);
    };

    const onWindowMouseMove = (e: MouseEvent) => {
      if (!active || !isMouse) return;
      if (resizable && mode === 'header') {
        applyResizeOffset(e.clientY);
      } else {
        applyDragOffset(e.clientY - dragOriginY);
      }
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
  }, [headerNode, scrollNode, mouseBreakpointPx, restrictTouchToBreakpoint, resizable]);

  const shouldIgnoreBackdropClick = useCallback(() => {
    return Date.now() - lastDragEndTimeRef.current < 260;
  }, []);

  return {
    backdropRef,
    sheetRef,
    headerRef,
    contentScrollRef,
    heightDvh,
    setHeightDvh,
    isFullHeight: heightDvh >= 98,
    isDesktopDrawer,
    shouldIgnoreBackdropClick,
  };
}
