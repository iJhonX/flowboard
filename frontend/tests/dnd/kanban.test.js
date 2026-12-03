import { describe, expect, it } from 'vitest';
import { columnDroppableId, computeMove, kanbanCollision } from '../../src/dnd/kanban';

// Layout simulado: columnas de 264px separadas 16px; la altura de cada lista
// depende de cuántas tarjetas tiene (como en la página real).
const COLUMN_WIDTH = 264;
const COLUMN_GAP = 40;
const LIST_TOP = 180;
const CARD_HEIGHT = 100;
const CARD_STEP = 108;

const rect = (left, top, width, height) => ({
  left,
  top,
  width,
  height,
  right: left + width,
  bottom: top + height,
});

function buildColumns(...cardIdsPerColumn) {
  return cardIdsPerColumn.map((ids, i) => ({
    id: i + 1,
    cards: ids.map((id) => ({ id, column_id: i + 1 })),
  }));
}

function layout(columns) {
  const containers = [];
  const rects = new Map();
  const add = (id, data, r) => {
    containers.push({ id, data: { current: data } });
    rects.set(id, r);
  };
  columns.forEach((column, i) => {
    const left = i * (COLUMN_WIDTH + COLUMN_GAP);
    const height = Math.max(0, column.cards.length * CARD_STEP - 8);
    add(
      columnDroppableId(column.id),
      { type: 'column', columnId: column.id },
      rect(left, LIST_TOP, COLUMN_WIDTH, height)
    );
    column.cards.forEach((card, j) => {
      add(
        String(card.id),
        { type: 'card', columnId: column.id },
        rect(left, LIST_TOP + j * CARD_STEP, COLUMN_WIDTH, CARD_HEIGHT)
      );
    });
  });
  return { containers, rects };
}

function collide(columns, activeId, x, y, { keyboard = false } = {}) {
  const { containers, rects } = layout(columns);
  const [first] = kanbanCollision(
    {
      active: { id: String(activeId) },
      collisionRect: rect(x - COLUMN_WIDTH / 2, y - CARD_HEIGHT / 2, COLUMN_WIDTH, CARD_HEIGHT),
      droppableContainers: containers,
      droppableRects: rects,
      pointerCoordinates: keyboard ? null : { x, y },
    },
    columns
  );
  if (!first) return null;
  const container = containers.find((c) => c.id === first.id);
  return { id: String(first.id), data: container.data };
}

const columnX = (index) => index * (COLUMN_WIDTH + COLUMN_GAP) + COLUMN_WIDTH / 2;
const idsOf = (columns) => columns.map((c) => c.cards.map((x) => x.id));

describe('kanbanCollision', () => {
  const columns = buildColumns([1, 2, 3], [4], []);

  it('elige la columna por posición horizontal aunque el puntero quede muy por debajo', () => {
    expect(collide(columns, 1, columnX(1), 700).id).toBe('column-2');
  });

  it('apunta a la tarjeta más cercana dentro de la columna', () => {
    expect(collide(columns, 4, columnX(0), LIST_TOP + CARD_STEP + 40).id).toBe('2');
  });

  it('apunta a la columna cuando está vacía', () => {
    expect(collide(columns, 1, columnX(2), 200).id).toBe('column-3');
  });

  it('en el hueco entre columnas se queda en la columna actual', () => {
    const gapX = COLUMN_WIDTH + COLUMN_GAP / 2;
    expect(['1', '2', '3']).toContain(collide(columns, 1, gapX, 300).id);
    expect(collide(columns, 4, gapX, 200).id).toBe('4');
  });

  it('funciona sin puntero (arrastre con teclado)', () => {
    expect(collide(columns, 1, columnX(2), 230, { keyboard: true }).id).toBe('column-3');
  });
});

describe('arrastre con el puntero quieto', () => {
  // Regresión de "Maximum update depth exceeded": al mover la tarjeta cambia el
  // layout, y recalcular el destino no debe devolverla a la columna anterior.
  it('cambia de columna como mucho una vez en cualquier posición', () => {
    const start = buildColumns([1, 2, 3], [4], [], [5, 6, 7, 8]);
    const offenders = [];

    for (const activeId of [1, 3, 4, 8]) {
      for (let x = -50; x <= 1300; x += 7) {
        for (let y = 120; y <= 800; y += 13) {
          let columns = start;
          let crossMoves = 0;
          for (let step = 0; step < 10; step += 1) {
            const over = collide(columns, activeId, x, y);
            if (!over || over.id === String(activeId)) break;
            const result = computeMove(columns, String(activeId), over);
            if (!result?.crossColumn) break;
            columns = result.columns;
            crossMoves += 1;
          }
          if (crossMoves > 1) offenders.push({ activeId, x, y });
        }
      }
    }

    expect(offenders).toEqual([]);
  });
});

describe('computeMove', () => {
  const columns = buildColumns([1, 2], [3]);
  const over = (id, type, columnId) => ({ id, data: { current: { type, columnId } } });

  it('inserta delante de la tarjeta objetivo de otra columna', () => {
    const result = computeMove(columns, '1', over('3', 'card', 2));
    expect(idsOf(result.columns)).toEqual([[2], [1, 3]]);
    expect(result).toMatchObject({ targetColId: 2, finalIndex: 0, crossColumn: true });
  });

  it('añade al final cuando se suelta sobre la columna', () => {
    const result = computeMove(columns, '1', over('column-2', 'column', 2));
    expect(idsOf(result.columns)).toEqual([[2], [3, 1]]);
  });

  it('reordena dentro de la misma columna', () => {
    const result = computeMove(columns, '1', over('2', 'card', 1));
    expect(idsOf(result.columns)).toEqual([[2, 1], [3]]);
    expect(result.crossColumn).toBe(false);
  });
});
