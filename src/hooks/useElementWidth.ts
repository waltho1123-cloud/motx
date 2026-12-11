import { useLayoutEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';

/**
 * 以 ResizeObserver 量測元素的可用寬度（clientWidth，px）。
 * 第一次量測完成前回傳 null，呼叫端據此先不畫內容，避免閃一下錯誤的版面。
 */
export function useElementWidth<T extends HTMLElement>(): [RefObject<T | null>, number | null] {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState<number | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => setWidth(el.clientWidth);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  return [ref, width];
}
