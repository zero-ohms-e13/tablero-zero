// Subáreas de un área (solo coach): crear, renombrar y borrar. Borrar deja tareas e integrantes en el área.
import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';
import { useSubareas } from '../lib/datos';
import type { Area } from '../lib/tipos';
import { Alerta, Boton, Sheet, claseCampo, useToast } from './ui';

function mensaje(e: unknown) {
  const m = (e as { message?: string })?.message ?? String(e);
  if (/subareas_nombre_unico|duplicate key/i.test(m)) return 'Ya hay una subárea con ese nombre en esta área.';
  if (/check constraint/i.test(m)) return 'El nombre debe tener de 2 a 40 letras.';
  if (/Failed to fetch|NetworkError/i.test(m)) return 'Sin internet. Intenta cuando vuelva la conexión.';
  return m;
}

export function GestionSubareas({ area, abierto, onCerrar }: { area: Area | undefined; abierto: boolean; onCerrar: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const { data: todas = [] } = useSubareas();
  const subs = todas.filter((s) => s.area_id === area?.id);
  const [nueva, setNueva] = useState('');
  const [editando, setEditando] = useState<{ id: string; nombre: string } | null>(null);
  const [borrar, setBorrar] = useState<{ id: string; nombre: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refrescar = () => ['subareas', 'tareas', 'membresias'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
  const cambio = useMutation({
    mutationFn: async (op: { tipo: 'crear' | 'renombrar' | 'borrar'; id?: string; nombre?: string }) => {
      const r =
        op.tipo === 'crear'
          ? await supabase.from('subareas').insert({ area_id: area!.id, nombre: op.nombre!.trim(), orden: subs.length + 1 }).select('id')
          : op.tipo === 'renombrar'
            ? await supabase.from('subareas').update({ nombre: op.nombre!.trim() }).eq('id', op.id!).select('id')
            : await supabase.from('subareas').delete().eq('id', op.id!).select('id');
      if (r.error) throw r.error;
      if (!r.data?.length) throw new Error('No se guardó. Revisa que sigas con sesión de coach.');
    },
    onSuccess: refrescar,
  });

  async function crear(e: FormEvent) {
    e.preventDefault();
    const n = nueva.trim();
    if (n.length < 2) return setError('Escribe un nombre de al menos 2 letras.');
    setError(null);
    try {
      await cambio.mutateAsync({ tipo: 'crear', nombre: n });
      setNueva('');
      toast({ titulo: 'Subárea creada.', texto: n });
    } catch (err) {
      setError(mensaje(err));
    }
  }

  async function renombrar(e: FormEvent) {
    e.preventDefault();
    if (!editando) return;
    if (editando.nombre.trim().length < 2) return setError('Escribe un nombre de al menos 2 letras.');
    setError(null);
    try {
      await cambio.mutateAsync({ tipo: 'renombrar', id: editando.id, nombre: editando.nombre });
      setEditando(null);
      toast({ titulo: 'Nombre cambiado.' });
    } catch (err) {
      setError(mensaje(err));
    }
  }

  async function confirmarBorrar() {
    if (!borrar) return;
    try {
      await cambio.mutateAsync({ tipo: 'borrar', id: borrar.id });
      toast({ titulo: 'Subárea borrada.', texto: 'Sus tareas e integrantes siguen en el área.' });
      setBorrar(null);
    } catch (err) {
      setError(mensaje(err));
      setBorrar(null);
    }
  }

  const cerrar = () => {
    setError(null);
    setEditando(null);
    setBorrar(null);
    onCerrar();
  };

  return (
    <Sheet abierto={abierto} onCerrar={cerrar} titulo={borrar ? 'Borrar subárea' : `Subáreas de ${area?.nombre ?? ''}`}>
      {borrar ? (
        <div className="flex flex-col gap-3">
          <p className="m-0 text-sm leading-[1.45] text-tinta-2">
            Se borra <strong>{borrar.nombre}</strong>. Sus tareas e integrantes se quedan en {area?.nombre}, sin subárea. No se borra ninguna tarea.
          </p>
          <Boton onClick={() => void confirmarBorrar()} disabled={cambio.isPending}>Sí, borrar subárea</Boton>
          <Boton variante="fantasma" onClick={() => setBorrar(null)}>Cancelar</Boton>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <p className="m-0 text-sm leading-[1.45] text-tinta-2">
            Las subáreas ordenan y filtran el tablero. Los líderes del área ven y mueven todas sus tareas.
          </p>
          {error && <Alerta>{error}</Alerta>}
          {subs.length === 0 && <p className="m-0 text-sm text-tinta-3">Esta área todavía no tiene subáreas.</p>}
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {subs.map((s) =>
              editando?.id === s.id ? (
                <li key={s.id}>
                  <form onSubmit={renombrar} className="flex gap-2">
                    <label htmlFor={`sub-${s.id}`} className="sr-only">Nuevo nombre</label>
                    <input id={`sub-${s.id}`} value={editando.nombre} maxLength={40} onChange={(e) => setEditando({ ...editando, nombre: e.target.value })} className={claseCampo} />
                    <Boton type="submit" alto={48} disabled={cambio.isPending} className="shrink-0 px-4">Guardar</Boton>
                  </form>
                </li>
              ) : (
                <li key={s.id} className="flex items-center gap-2 rounded-campo border border-linea bg-white px-3 py-2">
                  <span className="min-w-0 flex-1 truncate text-[15px] text-tinta">{s.nombre}</span>
                  <button type="button" onClick={() => { setError(null); setEditando({ id: s.id, nombre: s.nombre }); }} className="h-11 bg-transparent px-2 text-sm font-semibold text-vino underline">Renombrar</button>
                  <button type="button" onClick={() => setBorrar({ id: s.id, nombre: s.nombre })} className="h-11 bg-transparent px-2 text-sm font-semibold text-urgente underline">Borrar</button>
                </li>
              ),
            )}
          </ul>
          <form onSubmit={crear} className="flex flex-col gap-1.5">
            <label htmlFor="sub-nueva" className="text-[13px] font-semibold text-vino">Nueva subárea</label>
            <div className="flex gap-2">
              <input id="sub-nueva" value={nueva} maxLength={40} onChange={(e) => setNueva(e.target.value)} placeholder="Redes Sociales" className={claseCampo} />
              <Boton type="submit" disabled={cambio.isPending} className="shrink-0 px-4">Agregar</Boton>
            </div>
          </form>
        </div>
      )}
    </Sheet>
  );
}
