// Subáreas (migración 17): grupos dentro de un área, con permisos de área. PGlite, datos ficticios.
import { beforeAll, describe, expect, it } from 'vitest';
import { crearBase, T, U } from './pglite';

type Base = Awaited<ReturnType<typeof crearBase>>;
let b: Base;
let PROG = '';
let LOGI = '';
const S_REDES = '00000000-0000-0000-0000-00000000b501';
const S_NOTE = '00000000-0000-0000-0000-00000000b502';
const S_PROG = '00000000-0000-0000-0000-00000000b503';
const S_MECA = '00000000-0000-0000-0000-00000000b504';

const q = async <R,>(sql: string) => (await b.db.query<R>(sql)).rows;
const uid = (n: number) => `00000000-0000-0000-0000-0000000d77${String(n).padStart(2, '0')}`;
type Pay = Record<string, unknown>;
const guardar = (quien: string, p: Pay) => b.como<{ r: { id: string } }>(quien, `select public.guardar_tarea('${JSON.stringify(p)}'::jsonb) as r`).then((x) => x[0].r);
const falla = (quien: string | null, sql: string) => b.falla(quien, sql);

beforeAll(async () => {
  b = await crearBase();
  const a = (await b.db.query<{ id: string; nombre: string }>(`select id, nombre from public.areas`)).rows;
  PROG = a.find((x) => x.nombre === 'Programación')!.id;
  LOGI = a.find((x) => x.nombre === 'Logística')!.id;
  await b.como(U.coach, `insert into public.subareas (id, area_id, nombre, orden) values
    ('${S_REDES}', '${LOGI}', 'Redes Sociales', 1), ('${S_NOTE}', '${LOGI}', 'Notebook/Portafolio', 2), ('${S_PROG}', '${PROG}', 'Electrónica', 1)`);
}, 60_000);

describe('Subáreas', () => {
  it('cualquier sesión las lee; solo el coach las crea, renombra o borra', async () => {
    expect((await b.como<{ n: number }>(U.sofia, `select count(*)::int n from public.subareas`))[0].n).toBe(3);
    expect(await falla(U.sofia, `insert into public.subareas (area_id, nombre) values ('${LOGI}', 'Ventas')`)).toMatch(/row-level security/);
    // Ni el líder del área
    const lider = (await q<{ usuario_id: string }>(`select usuario_id from public.membresias where area_id = '${PROG}' and es_lider limit 1`))[0].usuario_id;
    expect(await falla(lider, `insert into public.subareas (area_id, nombre) values ('${PROG}', 'Sensores')`)).toMatch(/row-level security/);
    await b.como(lider, `update public.subareas set nombre = 'X' where id = '${S_PROG}'`);
    expect((await q<{ nombre: string }>(`select nombre from public.subareas where id = '${S_PROG}'`))[0].nombre).toBe('Electrónica');
    expect(await falla(null, `select * from public.subareas`)).toMatch(/permission denied/);
  });

  it('no se repite el nombre dentro de un área (sin importar mayúsculas)', async () => {
    expect(await falla(U.coach, `insert into public.subareas (area_id, nombre) values ('${LOGI}', ' redes sociales ')`)).toMatch(/duplicate key|unique/);
    await b.como(U.coach, `insert into public.subareas (area_id, nombre) values ('${PROG}', 'Redes Sociales')`); // otra área: sí
  });

  it('una tarea solo puede llevar una subárea de su propia área', async () => {
    expect(await falla(U.coach, `update public.tareas set subarea_id = '${S_REDES}' where id = '${T.odometria}'`)).toMatch(/foreign key|violates/);
    await b.como(U.coach, `update public.tareas set subarea_id = '${S_REDES}' where id = '${T.post}'`);
    expect((await q<{ s: string }>(`select subarea_id s from public.tareas where id = '${T.post}'`))[0].s).toBe(S_REDES);
  });

  it('el responsable sin liderazgo no puede cambiar la subárea de su tarea; la líder del área sí', async () => {
    await b.como(U.coach, `insert into public.subareas (id, area_id, nombre) values ('${S_MECA}', (select id from public.areas where nombre = 'Mecánica'), 'Chasis')`);
    expect(await falla(U.diego, `update public.tareas set subarea_id = '${S_MECA}' where id = '${T.cableado}'`)).toMatch(/Solo tu líder o el coach/);
    await b.como(U.sofia, `update public.tareas set subarea_id = '${S_NOTE}' where id = '${T.post}'`);
    expect((await q<{ s: string }>(`select subarea_id s from public.tareas where id = '${T.post}'`))[0].s).toBe(S_NOTE);
  });

  it('guardar_tarea guarda la subárea y rechaza una de otra área', async () => {
    const base = (over: Pay): Pay => ({
      id: uid(1), nueva: true, titulo: 'Publicar avance', para_que_sirve: '', area_id: LOGI, subarea_id: S_REDES, meta_id: null,
      robot: 'FTC', fecha_limite: null, herramienta_url: null, responsables: [U.sofia], pasos: [], ...over,
    });
    await guardar(U.coach, base({}));
    expect((await q<{ s: string }>(`select subarea_id s from public.tareas where id = '${uid(1)}'`))[0].s).toBe(S_REDES);
    expect(await falla(U.coach, `select public.guardar_tarea('${JSON.stringify(base({ id: uid(2), subarea_id: S_PROG }))}'::jsonb)`)).toMatch(/no es del área/);
    // Sin subárea sigue funcionando como antes
    await guardar(U.coach, base({ id: uid(3), subarea_id: null }));
    expect((await q<{ s: string | null }>(`select subarea_id s from public.tareas where id = '${uid(3)}'`))[0].s).toBeNull();
  });

  it('la membresía puede llevar subárea de su área; borrar la subárea deja tarea e integrante en el área', async () => {
    await b.como(U.coach, `update public.membresias set subarea_id = '${S_REDES}' where usuario_id = '${U.sofia}' and area_id = '${LOGI}'`);
    expect(await falla(U.coach, `update public.membresias set subarea_id = '${S_PROG}' where usuario_id = '${U.sofia}' and area_id = '${LOGI}'`)).toMatch(/foreign key|violates/);
    await b.como(U.coach, `update public.tareas set subarea_id = '${S_REDES}' where id = '${T.post}'`);
    await b.como(U.coach, `delete from public.subareas where id = '${S_REDES}'`);
    const t = (await q<{ a: string; s: string | null }>(`select area_id a, subarea_id s from public.tareas where id = '${T.post}'`))[0];
    expect(t).toEqual({ a: LOGI, s: null });
    const m = (await q<{ s: string | null }>(`select subarea_id s from public.membresias where usuario_id = '${U.sofia}' and area_id = '${LOGI}'`))[0];
    expect(m.s).toBeNull();
  });
});
