/** Lo que se muestra cuando Mercado Libre bloquea una publicación; el detalle que se pueda averiguar va a continuación. */
export const BLOQUEO_MELI = 'Mercado Libre bloqueó o suspendió la publicación.';

const ESTADOS: Record<string, string> = {
    forbidden: 'prohibida', suspended: 'suspendida', waiting_for_patch: 'esperando una corrección', held: 'retenida', banned: 'vetada', under_review: 'en revisión', inactive: 'inactiva',
};

/** Mercado Libre manda los motivos con etiquetas HTML. */
const limpio = (v: unknown) => String(v ?? '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();

/** Motivo y forma de corregirlo de las infracciones de una publicación, venga la respuesta con la forma que venga. */
export function leerInfracciones(respuesta: any): { motivo: string; remedio: string } {
    const lista: any[] = Array.isArray(respuesta) ? respuesta : (respuesta?.infractions ?? respuesta?.results ?? []);
    const juntar = (valores: unknown[]) => [...new Set(valores.map(limpio).filter(Boolean))].join(' ');
    const textos = (x: any, tipo: string) => (Array.isArray(x?.wordings) ? x.wordings : []).filter((w: any) => String(w?.type ?? w?.kind ?? '').toUpperCase() === tipo).map((w: any) => w?.value);
    return {
        motivo: juntar(lista.flatMap((x) => [x?.reason, ...textos(x, 'REASON')])),
        remedio: juntar(lista.flatMap((x) => [x?.remedy, ...textos(x, 'REMEDY')])),
    };
}

export function explicarBloqueoMeli(item: any, infracciones: any, categoria: string | null): string {
    const estados = [...(Array.isArray(item?.sub_status) ? item.sub_status : []), item?.status]
        .map((e) => ESTADOS[String(e ?? '').toLowerCase()]).filter(Boolean);
    const { motivo, remedio } = leerInfracciones(infracciones);
    return [
        BLOQUEO_MELI,
        estados.length ? `Estado: ${[...new Set(estados)].join(', ')}.` : '',
        motivo ? `Motivo: ${motivo}` : 'Mercado Libre no entrega el motivo por esta vía: míralo en Mercado Libre → Publicaciones.',
        remedio ? `Cómo corregirlo: ${remedio}` : '',
        categoria ? `Categoría actual: ${categoria}.` : '',
    ].filter(Boolean).join(' ').slice(0, 500);
}
