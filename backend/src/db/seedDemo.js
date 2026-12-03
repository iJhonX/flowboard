/**
 * Crea (o restaura) los datos de demostración: dos cuentas, un equipo y un
 * tablero con tarjetas, asignados, fechas, comentarios, actividad y
 * notificaciones sin leer.
 *
 *   npm run seed:demo -- --dry-run   muestra qué se borraría, sin tocar nada
 *   npm run seed:demo                borra y recrea los datos de la demo
 *
 * Alcance del borrado: SOLO los equipos cuyo owner es una de las dos cuentas
 * de demo (con sus tableros, tarjetas, comentarios, actividad y
 * notificaciones) y las notificaciones de esas cuentas. El resto de usuarios
 * y equipos no se toca. Las cuentas se actualizan en vez de borrarse, así
 * conservan su id y las sesiones abiertas siguen funcionando.
 *
 * Variables opcionales: DEMO_PASSWORD, DEMO_EMAIL_DOMAIN.
 */
import 'dotenv/config';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { pool } from '../config/postgres.js';
import { connectMongo } from '../config/mongo.js';
import { Comment } from '../models/comment.model.js';
import { ActivityLog } from '../models/activityLog.model.js';
import { Notification } from '../models/notification.model.js';

const DOMAIN = process.env.DEMO_EMAIL_DOMAIN ?? 'flowboard.test';
// Contraseña pública a propósito: es una cuenta de demostración que se resiembra.
const PASSWORD = process.env.DEMO_PASSWORD ?? 'Demo1234!';
const DRY_RUN = process.argv.includes('--dry-run');

const ACCOUNTS = {
  owner: { name: 'Demo FlowBoard', email: `demo@${DOMAIN}` },
  member: { name: 'Laura Demo', email: `demo.member@${DOMAIN}` },
};

const COLUMNS = ['Por hacer', 'En progreso', 'En revisión', 'Hecho'];

// column: índice en COLUMNS · due: días desde hoy · who: claves de ACCOUNTS
const CARDS = [
  { key: 'onboarding', column: 0, title: 'Diseñar pantalla de bienvenida', description: 'Primera vista para usuarios sin equipos: explicar en tres pasos cómo empezar.', due: 7, who: ['member'] },
  { key: 'export', column: 0, title: 'Exportar tablero a CSV', description: 'Una fila por tarjeta con columna, asignados y fecha límite.', due: 14, who: [] },
  { key: 'labels', column: 0, title: 'Etiquetas de colores en las tarjetas', description: 'Modelo labels / card_labels y filtro por etiqueta.', due: null, who: [] },
  { key: 'mobile', column: 1, title: 'Ajustar el tablero en móvil', description: 'Las columnas deben desplazarse en horizontal sin romper el arrastre.', due: 2, who: ['owner', 'member'] },
  { key: 'tokens', column: 1, title: 'Revocación de refresh tokens', description: 'Cerrar sesión debe invalidar el token también en el servidor.', due: 5, who: ['owner'] },
  { key: 'search', column: 2, title: 'Búsqueda de tarjetas', description: 'Resalta coincidencias por título o descripción sin romper el drag & drop.', due: 1, who: ['member'] },
  { key: 'notifications', column: 2, title: 'Paginación de notificaciones', description: 'Paginación por cursor con botón "Cargar más".', due: -1, who: ['owner'] },
  { key: 'realtime', column: 3, title: 'Tiempo real con Socket.io', description: 'Salas por tablero y salas personales por usuario.', due: -10, who: ['owner'] },
  { key: 'deploy', column: 3, title: 'Despliegue en producción', description: 'Frontend en Vercel, API en Render, datos en Neon y Atlas.', due: -3, who: ['owner', 'member'] },
];

// En orden cronológico. {owner} / {member} se reemplazan por el email.
const COMMENTS = [
  { card: 'deploy', by: 'owner', text: 'Desplegado. El health check responde con Postgres y Mongo arriba.' },
  { card: 'search', by: 'member', text: 'Listo para revisar: las tarjetas que no coinciden se atenúan en vez de ocultarse.' },
  { card: 'search', by: 'owner', text: 'Probado, funciona también mientras arrastro una tarjeta.' },
  { card: 'mobile', by: 'member', text: '@{owner} en pantallas angostas el scroll compite con el arrastre, ¿lo vemos?' },
  { card: 'mobile', by: 'owner', text: 'Sí. @{member} probá subiendo la distancia de activación del sensor.' },
  { card: 'notifications', by: 'owner', text: '@{member} ¿podés revisar el botón "Cargar más" antes de pasarlo a Hecho?' },
];

async function findOwnedData(userIds) {
  const { rows: teams } = await pool.query('SELECT id, name FROM teams WHERE owner_id = ANY($1::int[])', [userIds]);
  const teamIds = teams.map((t) => t.id);
  const { rows: boards } = await pool.query('SELECT id FROM boards WHERE team_id = ANY($1::int[])', [teamIds]);
  const boardIds = boards.map((b) => b.id);
  const { rows: cards } = await pool.query(
    'SELECT k.id FROM cards k JOIN columns c ON c.id = k.column_id WHERE c.board_id = ANY($1::int[])',
    [boardIds]
  );
  return { teams, teamIds, boardIds, cardIds: cards.map((k) => k.id) };
}

/** Parte relacional en una sola transacción: o queda la demo completa, o nada cambia. */
async function seedPostgres(passwordHash) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const users = {};
    for (const [key, account] of Object.entries(ACCOUNTS)) {
      const { rows } = await client.query(
        `INSERT INTO users (name, email, password_hash) VALUES ($1, $2, $3)
         ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name, password_hash = EXCLUDED.password_hash
         RETURNING id, name, email`,
        [account.name, account.email, passwordHash]
      );
      users[key] = rows[0];
    }

    await client.query('DELETE FROM teams WHERE owner_id = ANY($1::int[])', [
      Object.values(users).map((u) => u.id),
    ]);

    const {
      rows: [team],
    } = await client.query('INSERT INTO teams (name, owner_id) VALUES ($1, $2) RETURNING id', [
      'Equipo Demo',
      users.owner.id,
    ]);
    await client.query(
      `INSERT INTO team_members (team_id, user_id, role) VALUES ($1, $2, 'owner'), ($1, $3, 'member')`,
      [team.id, users.owner.id, users.member.id]
    );
    const {
      rows: [board],
    } = await client.query('INSERT INTO boards (team_id, name, description) VALUES ($1, $2, $3) RETURNING id', [
      team.id,
      'Sprint Demo',
      'Tablero de ejemplo para recorrer las funciones de FlowBoard',
    ]);

    const columns = [];
    for (const [position, name] of COLUMNS.entries()) {
      const { rows } = await client.query(
        'INSERT INTO columns (board_id, name, position) VALUES ($1, $2, $3) RETURNING id, name',
        [board.id, name, position]
      );
      columns.push(rows[0]);
    }

    const cards = {};
    const nextPosition = columns.map(() => 0);
    for (const card of CARDS) {
      const { rows } = await client.query(
        `INSERT INTO cards (column_id, title, description, position, due_date, created_by)
         VALUES ($1, $2, $3, $4, CURRENT_DATE + $5::int, $6) RETURNING id, title`,
        [columns[card.column].id, card.title, card.description, nextPosition[card.column]++, card.due, users.owner.id]
      );
      cards[card.key] = rows[0];
      for (const who of card.who) {
        await client.query('INSERT INTO card_assignees (card_id, user_id) VALUES ($1, $2)', [
          rows[0].id,
          users[who].id,
        ]);
      }
    }

    await client.query('COMMIT');
    return { users, boardId: board.id, columns, cards };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/** Comentarios, actividad y notificaciones con los mismos formatos que genera la API. */
async function seedMongo({ users, boardId, columns, cards }) {
  const comments = [];
  const activity = [];
  const notifications = [];
  // Fechas escalonadas en las horas previas para que el feed se lea como historia real.
  const total = columns.length + CARDS.length * 2 + COMMENTS.length;
  let step = 0;
  const nextDate = () => new Date(Date.now() - (total - step++) * 11 * 60 * 1000);

  const log = (user, actionType, metadata, createdAt) =>
    activity.push({ board_id: boardId, user_id: user.id, user_name: user.name, action_type: actionType, metadata, created_at: createdAt });
  const notify = (user, type, message, cardId, createdAt) =>
    notifications.push({ user_id: user.id, type, message, board_id: boardId, related_card_id: cardId, created_at: createdAt });

  for (const column of columns) {
    log(users.owner, 'column_created', { columnId: column.id, columnName: column.name }, nextDate());
  }

  for (const card of CARDS) {
    const { id, title } = cards[card.key];
    log(users.owner, 'card_created', { cardId: id, title }, nextDate());
    const date = nextDate();
    for (const who of card.who) {
      log(users.owner, 'card_assigned', { cardId: id, title, assigneeName: users[who].name }, date);
      if (who !== 'owner') {
        notify(users[who], 'assignment', `${users.owner.name} te asignó a la tarjeta "${title}"`, id, date);
      }
    }
  }

  for (const comment of COMMENTS) {
    const author = users[comment.by];
    const card = cards[comment.card];
    const text = comment.text.replace('{owner}', users.owner.email).replace('{member}', users.member.email);
    const date = nextDate();
    comments.push({ card_id: card.id, user_id: author.id, user_name: author.name, text, created_at: date });
    log(author, 'comment_created', { cardId: card.id, cardTitle: card.title, preview: text.slice(0, 80) }, date);
    for (const user of Object.values(users)) {
      if (user.id !== author.id && text.includes(`@${user.email}`)) {
        notify(user, 'mention', `${author.name} te mencionó en un comentario: "${text.slice(0, 80)}"`, card.id, date);
      }
    }
  }

  await Comment.insertMany(comments);
  await ActivityLog.insertMany(activity);
  await Notification.insertMany(notifications);
  return { comments: comments.length, activity: activity.length, notifications: notifications.length };
}

async function main() {
  const host = new URL(process.env.DATABASE_URL).hostname;
  console.log(`Base de datos: ${host}`);

  // Conectar a Mongo antes de escribir nada: si falla, no queda la demo a medias.
  await connectMongo();

  const { rows: existing } = await pool.query('SELECT id, email FROM users WHERE email = ANY($1::text[])', [
    Object.values(ACCOUNTS).map((a) => a.email),
  ]);
  const userIds = existing.map((u) => u.id);
  const old = await findOwnedData(userIds);

  const commentFilter = { card_id: { $in: old.cardIds } };
  const activityFilter = { board_id: { $in: old.boardIds } };
  const notificationFilter = { $or: [{ user_id: { $in: userIds } }, { board_id: { $in: old.boardIds } }] };

  console.log(
    `A reemplazar: ${old.teams.length} equipo(s) [${old.teams.map((t) => t.name).join(', ')}], ` +
      `${old.boardIds.length} tablero(s), ${old.cardIds.length} tarjeta(s), ` +
      `${await Comment.countDocuments(commentFilter)} comentario(s), ` +
      `${await ActivityLog.countDocuments(activityFilter)} registro(s) de actividad, ` +
      `${await Notification.countDocuments(notificationFilter)} notificación(es)`
  );

  if (DRY_RUN) {
    console.log('Dry run: no se modificó nada.');
    return;
  }

  const seeded = await seedPostgres(await bcrypt.hash(PASSWORD, 10));

  await Comment.deleteMany(commentFilter);
  await ActivityLog.deleteMany(activityFilter);
  await Notification.deleteMany(notificationFilter);
  const counts = await seedMongo(seeded);

  console.log(
    `Demo lista: tablero ${seeded.boardId}, ${COLUMNS.length} columnas, ${CARDS.length} tarjetas, ` +
      `${counts.comments} comentarios, ${counts.activity} registros de actividad, ` +
      `${counts.notifications} notificaciones sin leer.`
  );
  console.log(`Cuentas: ${seeded.users.owner.email} (owner) y ${seeded.users.member.email} (member).`);
}

main()
  .catch((err) => {
    console.error('No se pudo sembrar la demo:', err.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    await mongoose.disconnect();
    await pool.end();
  });
