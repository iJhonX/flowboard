import { closestCenter } from '@dnd-kit/core';
import { arrayMove } from '@dnd-kit/sortable';

/** Id del droppable que representa la lista de tarjetas de una columna. */
export const columnDroppableId = (columnId) => `column-${columnId}`;

/**
 * Detección de colisión del tablero.
 *
 * La columna destino se decide SOLO por la posición horizontal. Es deliberado:
 * onDragOver mueve la tarjeta entre columnas a mitad del arrastre, lo que cambia
 * la altura de ambas. Si el destino dependiera de las alturas (intersección de
 * rectángulos), mover la tarjeta podría cambiar el destino de vuelta, y así sin
 * fin ("Maximum update depth exceeded"). La posición horizontal de las columnas
 * no cambia al mover tarjetas.
 *
 * - Puntero dentro del ancho de una columna: esa columna.
 * - Puntero en el hueco entre columnas o fuera del tablero: la columna donde
 *   está la tarjeta ahora (no se mueve).
 * - Dentro de la columna: la tarjeta más cercana, o la columna misma si está
 *   vacía o si se apunta por debajo de la última tarjeta (va al final).
 */
export function kanbanCollision(args, columns) {
  const { active, collisionRect, droppableContainers, droppableRects, pointerCoordinates } = args;
  // Con teclado no hay puntero: se usa el centro de la tarjeta arrastrada
  const x = pointerCoordinates?.x ?? collisionRect.left + collisionRect.width / 2;
  const y = pointerCoordinates?.y ?? collisionRect.top + collisionRect.height / 2;
  const activeId = String(active.id);

  const hovered = columns.find((column) => {
    const rect = droppableRects.get(columnDroppableId(column.id));
    return rect && x >= rect.left && x <= rect.right;
  });
  const target =
    hovered ?? columns.find((column) => column.cards.some((c) => String(c.id) === activeId));
  if (!target) return [];

  const cardIds = new Set(target.cards.map((c) => String(c.id)));
  const cards = droppableContainers.filter((container) => cardIds.has(String(container.id)));
  const wholeColumn = [{ id: columnDroppableId(target.id) }];
  if (cards.length === 0) return wholeColumn;

  if (!cardIds.has(activeId)) {
    const lowestBottom = Math.max(...cards.map((c) => droppableRects.get(c.id)?.bottom ?? 0));
    if (y > lowestBottom) return wholeColumn;
  }

  return closestCenter({ ...args, droppableContainers: cards });
}

/**
 * Calcula el movimiento de la tarjeta activa sobre el objetivo `over` en el
 * estado actual de columnas.
 * - Dentro de la misma columna: arrayMove (semántica dnd-kit estándar: la tarjeta
 *   ocupa la posición de la tarjeta sobre la que se suelta).
 * - Entre columnas: quitar de origen e insertar delante de la tarjeta objetivo
 *   (o al final si se suelta sobre el hueco de la columna).
 * Devuelve { columns, targetColId, finalIndex, crossColumn } o null si no hay cambio.
 */
export function computeMove(prevColumns, activeId, over) {
  const source = prevColumns.find((c) => c.cards.some((x) => String(x.id) === activeId));
  if (!source) return null;

  let targetColId;
  let overIndex; // null = soltar sobre el hueco de la columna (al final)
  if (over.data.current?.type === 'column') {
    targetColId = over.data.current.columnId;
    overIndex = null;
  } else if (over.data.current?.type === 'card') {
    targetColId = over.data.current.columnId;
    const targetCol = prevColumns.find((c) => c.id === targetColId);
    // Guard: el data de `over` puede quedar obsoleto tras un cambio de layout
    if (!targetCol) return null;
    overIndex = targetCol.cards.findIndex((x) => String(x.id) === over.id);
    if (overIndex === -1) return null;
  } else {
    return null;
  }

  const targetCol = prevColumns.find((c) => c.id === targetColId);
  // Guard de paridad con el caso anterior
  if (!targetCol) return null;
  const sameColumn = source.id === targetColId;

  if (sameColumn) {
    const oldIndex = source.cards.findIndex((x) => String(x.id) === activeId);
    const newIndex = overIndex === null ? source.cards.length - 1 : overIndex;
    if (oldIndex === newIndex) return null;
    const cards = arrayMove(source.cards, oldIndex, newIndex);
    return {
      columns: prevColumns.map((c) => (c.id === source.id ? { ...c, cards } : c)),
      targetColId: source.id,
      finalIndex: newIndex,
      crossColumn: false,
    };
  }

  const rest = source.cards.filter((x) => String(x.id) !== activeId);
  const moved = source.cards.find((x) => String(x.id) === activeId);
  const insertAt =
    overIndex === null ? targetCol.cards.length : Math.min(overIndex, targetCol.cards.length);
  const targetCards = [
    ...targetCol.cards.slice(0, insertAt),
    { ...moved, column_id: targetColId },
    ...targetCol.cards.slice(insertAt),
  ];
  return {
    columns: prevColumns.map((c) => {
      if (c.id === source.id) return { ...c, cards: rest };
      if (c.id === targetColId) return { ...c, cards: targetCards };
      return c;
    }),
    targetColId,
    finalIndex: insertAt,
    crossColumn: true,
  };
}
