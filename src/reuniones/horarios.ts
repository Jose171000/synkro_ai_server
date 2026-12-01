/**
 * Los huecos que se ofrecen para reunirse. Todo en hora de Lima, que no cambia de horario durante el año (UTC-5).
 * Se ajusta con variables: REUNION_DIAS («1,2,3,4,5», lunes = 1), REUNION_DESDE, REUNION_HASTA, REUNION_MINUTOS,
 * REUNION_ALMUERZO («13:00-14:00», «no» para no reservar un hueco) y REUNION_MARGEN (minutos libres antes y después de cada reunión).
 */
export interface Horario {
    dias: number[];
    desde: number;
    hasta: number;
    minutos: number;
    /** Con cuánta anticipación mínima se puede reservar, en horas. */
    anticipacion: number;
    /** Hasta cuántos días hacia adelante se ofrece. */
    horizonte: number;
    /** Minutos del día en que no se reúne nadie (el almuerzo del equipo), o null. */
    almuerzo: { desde: number; hasta: number } | null;
    /** Minutos que se dejan libres antes y después de lo que ya está ocupado. */
    margen: number;
}

/** Cuánto puede durar una reunión que reserva el cliente. */
export const DURACIONES = [30, 45, 60] as const;

/** La duración pedida si es una de las permitidas; si no, la de siempre. */
export const duracionValida = (pedida: unknown, porDefecto: number): number => (DURACIONES as readonly number[]).includes(Number(pedida)) ? Number(pedida) : porDefecto;

const DESFASE_LIMA = 5 * 3600 * 1000;
const MINUTO = 60 * 1000;
const DIA = 24 * 3600 * 1000;

const aMinutos = (hora: string | undefined, porDefecto: number) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(hora ?? '');
    return m ? Number(m[1]) * 60 + Number(m[2]) : porDefecto;
};

export function horarioDeAtencion(env: NodeJS.ProcessEnv = process.env): Horario {
    const dias = (env.REUNION_DIAS ?? '').split(',').map(Number).filter((d) => d >= 1 && d <= 7);
    const minutos = Number(env.REUNION_MINUTOS);
    const margen = Number(env.REUNION_MARGEN ?? 10);
    const rango = /^(\d{1,2}:\d{2})-(\d{1,2}:\d{2})$/.exec((env.REUNION_ALMUERZO ?? '13:00-14:00').trim());
    const almuerzo = rango ? { desde: aMinutos(rango[1], -1), hasta: aMinutos(rango[2], -1) } : null;
    return {
        dias: dias.length ? dias : [1, 2, 3, 4, 5],
        desde: aMinutos(env.REUNION_DESDE, 9 * 60),
        hasta: aMinutos(env.REUNION_HASTA, 18 * 60),
        minutos: minutos >= 15 && minutos <= 240 ? minutos : 30,
        anticipacion: 2,
        horizonte: 14,
        almuerzo: almuerzo && almuerzo.desde >= 0 && almuerzo.hasta > almuerzo.desde ? almuerzo : null,
        margen: margen >= 0 && margen <= 60 ? margen : 10,
    };
}

export interface Ocupado {
    start: string | Date;
    end: string | Date;
}

/** Inicios libres, en orden: dentro del horario, con anticipación suficiente, fuera del almuerzo y sin chocar (con margen) con nada ocupado. */
export function huecosLibres(horario: Horario, ocupados: readonly Ocupado[], ahora = new Date(), duracion = horario.minutos): Date[] {
    const minimo = ahora.getTime() + horario.anticipacion * 3600 * 1000;
    const margen = horario.margen * MINUTO;
    const bloques = ocupados.map((o) => [new Date(o.start).getTime() - margen, new Date(o.end).getTime() + margen]);
    // Medianoche de hoy en Lima, expresada en tiempo universal.
    const hoy = Math.floor((ahora.getTime() - DESFASE_LIMA) / DIA) * DIA + DESFASE_LIMA;
    const libres: Date[] = [];
    for (let i = 0; i <= horario.horizonte; i++) {
        const dia = hoy + i * DIA;
        const semana = new Date(dia - DESFASE_LIMA).getUTCDay() || 7;
        if (!horario.dias.includes(semana)) continue;
        for (let m = horario.desde; m + duracion <= horario.hasta; m += horario.minutos) {
            if (horario.almuerzo && m < horario.almuerzo.hasta && m + duracion > horario.almuerzo.desde) continue;
            const inicio = dia + m * MINUTO;
            const fin = inicio + duracion * MINUTO;
            if (inicio < minimo || bloques.some(([a, b]) => inicio < b && fin > a)) continue;
            libres.push(new Date(inicio));
        }
    }
    return libres;
}
