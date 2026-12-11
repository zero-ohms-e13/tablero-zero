-- Subáreas: grupos dentro de un área (p. ej. Logística → Notebook/Portafolio, Redes Sociales, Ventas y Recaudación).
--
-- Decisión de Jaime (2026-12-10): un área puede dividirse en subáreas; otras (Mecánica, Programación,
-- Rama femenil) siguen siendo una sola. Los líderes (y colíderes) del área gestionan TODAS sus subáreas:
-- la subárea organiza y filtra, no cambia permisos. Solo el coach crea, renombra o borra subáreas y
-- asigna la subárea de cada integrante.
--
-- Aditivo: tareas y membresías sin subárea siguen igual (columna nula). Borrar una subárea deja sus
-- tareas e integrantes en el área, sin subárea (ON DELETE SET NULL solo de la columna subarea_id).
-- Para revertir: quitar la tabla subareas y la columna subarea_id de tareas y membresias, y volver a
-- aplicar tareas_guardia y guardar_tarea de las migraciones 03 y 09. Se puede reaplicar sin duplicar nada.

create table if not exists public.subareas (
  id uuid primary key default gen_random_uuid(),
  area_id uuid not null references public.areas(id) on delete cascade,
  nombre text not null check (char_length(btrim(nombre)) between 2 and 40),
  orden int not null default 0,
  creada_at timestamptz not null default now(),
  unique (id, area_id)
);
create unique index if not exists subareas_nombre_unico on public.subareas (area_id, lower(btrim(nombre)));

alter table public.subareas enable row level security;
drop policy if exists subareas_select on public.subareas;
drop policy if exists subareas_write on public.subareas;
create policy subareas_select on public.subareas for select to authenticated using (true);
create policy subareas_write on public.subareas for all to authenticated
  using (public.es_coach()) with check (public.es_coach());
revoke all on public.subareas from anon;

-- La subárea siempre pertenece al área de la fila (FK compuesta). Al borrar la subárea solo se limpia subarea_id.
alter table public.tareas add column if not exists subarea_id uuid;
alter table public.membresias add column if not exists subarea_id uuid;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'tareas_subarea_fk') then
    alter table public.tareas add constraint tareas_subarea_fk
      foreign key (subarea_id, area_id) references public.subareas (id, area_id) on delete set null (subarea_id);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'membresias_subarea_fk') then
    alter table public.membresias add constraint membresias_subarea_fk
      foreign key (subarea_id, area_id) references public.subareas (id, area_id) on delete set null (subarea_id);
  end if;
end $$;
create index if not exists tareas_subarea_idx on public.tareas (subarea_id) where subarea_id is not null;

-- Guardia de tareas: un responsable que no es líder ni coach tampoco puede cambiar la subárea.
create or replace function public.tareas_guardia() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  gestor boolean := auth.uid() is null or public.puede_gestionar_tarea(old.id);
begin
  if not gestor then
    if new.titulo is distinct from old.titulo
      or new.para_que_sirve is distinct from old.para_que_sirve
      or new.area_id is distinct from old.area_id
      or new.subarea_id is distinct from old.subarea_id
      or new.meta_id is distinct from old.meta_id
      or new.robot is distinct from old.robot
      or new.fecha_limite is distinct from old.fecha_limite
      or new.herramienta_url is distinct from old.herramienta_url
      or new.creada_por is distinct from old.creada_por
      or new.aprobada_por is distinct from old.aprobada_por
      or new.aprobada_at is distinct from old.aprobada_at then
      raise exception 'Solo tu líder o el coach pueden editar esta tarea.' using errcode = '42501';
    end if;
    if new.estado = 'hecha' or old.estado = 'hecha' then
      raise exception 'Solo tu líder o el coach pueden aprobar la tarea.' using errcode = '42501';
    end if;
  end if;

  if new.estado = 'hecha' and old.estado <> 'hecha' then
    new.aprobada_por := coalesce(auth.uid(), new.aprobada_por);
    new.aprobada_at := coalesce(new.aprobada_at, now());
    new.pide_ayuda := false;
  elsif new.estado <> 'hecha' and old.estado = 'hecha' then
    new.aprobada_por := null;
    new.aprobada_at := null;
  end if;
  if not new.pide_ayuda then new.mensaje_ayuda := null; end if;
  new.actualizada_at := now();
  return new;
end $$;

-- guardar_tarea: igual que la migración 09, más "subarea_id" (opcional; debe ser del área de la tarea).
create or replace function public.guardar_tarea(p jsonb) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  v_id uuid := (p ->> 'id')::uuid;
  v_nueva boolean := coalesce((p ->> 'nueva')::boolean, false);
  v_version timestamptz := (p ->> 'version')::timestamptz;
  v_guardado uuid := nullif(p ->> 'guardado', '')::uuid;
  v_sub uuid := nullif(p ->> 'subarea_id', '')::uuid;
  v_resp uuid[] := coalesce(array(select jsonb_array_elements_text(coalesce(p -> 'responsables', '[]'::jsonb))::uuid), '{}');
  v_pasos jsonb := coalesce(p -> 'pasos', '[]'::jsonb);
  t public.tareas;
  paso jsonb;
  i int := 0;
  ajenos int;
begin
  if auth.uid() is null then raise exception 'Inicia sesión.' using errcode = '42501'; end if;
  if v_id is null then raise exception 'Falta el identificador de la tarea.' using errcode = '22023'; end if;
  if jsonb_typeof(v_pasos) <> 'array' then raise exception 'Pasos inválidos.' using errcode = '22023'; end if;
  if cardinality(v_resp) = 0 then raise exception 'Elige al menos a una persona responsable.' using errcode = '22023'; end if;

  if nullif(p ->> 'meta_id', '') is not null and not exists (
    select 1 from public.metas m where m.id = (p ->> 'meta_id')::uuid
      and (cardinality(m.areas) = 0 or (p ->> 'area_id')::uuid = any (m.areas))
  ) and not exists (
    select 1 from public.tareas x where x.id = v_id and x.meta_id = (p ->> 'meta_id')::uuid and x.area_id = (p ->> 'area_id')::uuid
  ) then
    raise exception 'Esa meta no corresponde al área de la tarea.' using errcode = '22023';
  end if;

  if v_sub is not null and not exists (
    select 1 from public.subareas s where s.id = v_sub and s.area_id = (p ->> 'area_id')::uuid
  ) then
    raise exception 'Esa subárea no es del área de la tarea.' using errcode = '22023';
  end if;

  select * into t from public.tareas where id = v_id for update;

  if t.id is null then
    if not v_nueva then
      raise exception 'La tarea ya no existe o no puedes editarla.' using errcode = 'P0002';
    end if;
    insert into public.tareas (id, titulo, para_que_sirve, area_id, subarea_id, meta_id, robot, fecha_limite, herramienta_url, creada_por, ultimo_guardado)
    values (v_id, trim(p ->> 'titulo'), coalesce(trim(p ->> 'para_que_sirve'), ''), (p ->> 'area_id')::uuid, v_sub,
            nullif(p ->> 'meta_id', '')::uuid, p ->> 'robot', nullif(p ->> 'fecha_limite', '')::timestamptz,
            nullif(trim(p ->> 'herramienta_url'), ''), auth.uid(), v_guardado);
  else
    if v_nueva and t.creada_por is distinct from auth.uid() then
      raise exception 'conflicto: ese identificador ya existe.' using errcode = 'PT409';
    end if;
    if v_guardado is not null and t.ultimo_guardado = v_guardado then
      if not public.puede_gestionar_tarea(v_id) then
        raise exception 'Solo tu líder o el coach pueden editar esta tarea.' using errcode = '42501';
      end if;
      return jsonb_build_object('id', v_id, 'version', t.actualizada_at, 'repetido', true);
    end if;
    if not v_nueva and (v_version is null or t.actualizada_at <> v_version) then
      raise exception 'conflicto: alguien más cambió esta tarea. Recarga para ver los cambios.' using errcode = 'PT409';
    end if;
    if not public.puede_gestionar_tarea(v_id) then
      raise exception 'Solo tu líder o el coach pueden editar esta tarea.' using errcode = '42501';
    end if;
    update public.tareas set
      titulo = trim(p ->> 'titulo'),
      para_que_sirve = coalesce(trim(p ->> 'para_que_sirve'), ''),
      area_id = (p ->> 'area_id')::uuid,
      subarea_id = v_sub,
      meta_id = nullif(p ->> 'meta_id', '')::uuid,
      robot = p ->> 'robot',
      fecha_limite = nullif(p ->> 'fecha_limite', '')::timestamptz,
      herramienta_url = nullif(trim(p ->> 'herramienta_url'), ''),
      ultimo_guardado = v_guardado
    where id = v_id;
    if not found then raise exception 'No tienes permiso para editar esta tarea.' using errcode = '42501'; end if;
  end if;

  delete from public.tarea_responsables where tarea_id = v_id and usuario_id <> all (v_resp);
  insert into public.tarea_responsables (tarea_id, usuario_id)
  select v_id, u from unnest(v_resp) u
  on conflict do nothing;
  if (select count(*) from public.tarea_responsables where tarea_id = v_id) <> (select count(distinct u) from unnest(v_resp) u) then
    raise exception 'No se pudo asignar a todas las personas elegidas.' using errcode = '42501';
  end if;

  select count(*) into ajenos from jsonb_array_elements(v_pasos) x
  join public.tarea_pasos tp on tp.id = (x ->> 'id')::uuid
  where tp.tarea_id <> v_id;
  if ajenos > 0 then raise exception 'Hay pasos que no son de esta tarea.' using errcode = '42501'; end if;
  if exists (select 1 from jsonb_array_elements(v_pasos) x where (x ->> 'id') is null) then
    raise exception 'Cada paso necesita identificador.' using errcode = '22023';
  end if;

  delete from public.tarea_pasos
  where tarea_id = v_id and id not in (select (x ->> 'id')::uuid from jsonb_array_elements(v_pasos) x);
  for paso in select * from jsonb_array_elements(v_pasos) loop
    i := i + 1;
    insert into public.tarea_pasos as tp (id, tarea_id, orden, texto)
    values ((paso ->> 'id')::uuid, v_id, i, trim(paso ->> 'texto'))
    on conflict (id) do update set orden = excluded.orden, texto = excluded.texto
      where (tp.orden, tp.texto) is distinct from (excluded.orden, excluded.texto);
  end loop;

  select * into t from public.tareas where id = v_id;
  return jsonb_build_object('id', v_id, 'version', t.actualizada_at);
end $$;

revoke execute on function public.guardar_tarea(jsonb) from public, anon;
grant execute on function public.guardar_tarea(jsonb) to authenticated;
