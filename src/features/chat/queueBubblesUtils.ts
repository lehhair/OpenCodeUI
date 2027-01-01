/**
 * 队列气泡拖拽重排的纯函数（从 QueueBubbles.tsx 拆出，方便测试与热更新）。
 */

/**
 * 由条目矩形与指针 Y 计算拖拽目标下标（官方 arrayMove 落点同款：
 * 指针越过条目中线即进入下一槽位）。
 */
export function computeDragTargetIndex(rects: Array<{ top: number; height: number }>, pointerY: number): number {
  if (rects.length === 0) return 0
  for (let index = 0; index < rects.length; index++) {
    const rect = rects[index]
    if (pointerY < rect.top + rect.height / 2) return index
  }
  return rects.length - 1
}

/** arrayMove 等价物：把 from 处的元素移动到 to 处 */
export function arrayMoveId<T>(list: T[], from: number, to: number): T[] {
  const next = list.slice()
  const [moved] = next.splice(from, 1)
  next.splice(to, 0, moved)
  return next
}
