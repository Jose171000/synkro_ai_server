/**
 * Proyectos de pago único (una página web, un desarrollo…): conviven con el plan mensual del cliente. El plazo se cuenta en días
 * hábiles —lunes a viernes, sin feriados de Perú— desde el día siguiente al primer pago. Funciones puras, sin base de datos.
 */
import { desglosarIgv, Importe } from './plan-comercial';

export const DIAS_HABILES_POR_DEFECTO = 45;
/** Con cuántos días hábiles de margen la entrega pasa a «por vencer». */
export const DIAS_HABILES_DE_AVISO = 5;

const redondear = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const fecha = (a: number, m: number, d: number) => new Date(Date.UTC(a, m - 1, d));
const texto = (d: Date) => d.toISOString().slice(0, 10);
const leer = (f: string) => { const [a, m, d] = f.slice(0, 10).split('-').map(Number); return fecha(a, m, d); };
const sumarDias = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);

/** Domingo de Pascua (algoritmo de Gauss/Meeus): de él salen Jueves y Viernes Santo, que cambian cada año. */
function pascua(a: number): Date {
    const g = a % 19;
    const c = Math.floor(a / 100);
    const h = (c - Math.floor(c / 4) - Math.floor((8 * c + 13) / 25) + 19 * g + 15) % 30;
    const i = h - Math.floor(h / 28) * (1 - Math.floor(29 / (h + 1)) * Math.floor((21 - g) / 11));
    const j = (a + Math.floor(a / 4) + i + 2 - c + Math.floor(c / 4)) % 7;
    const l = i - j;
    const mes = 3 + Math.floor((l + 40) / 44);
    return fecha(a, mes, l + 28 - 31 * Math.floor(mes / 4));
}

/**
 * Los 16 feriados nacionales de Perú (sin los «días no laborables» que el gobierno decreta para el sector público). Si la ley cambia
 * la lista, se corrige aquí; mientras tanto, la fecha límite de un proyecto también se puede escribir a mano.
 */
const FIJOS: [number, number][] = [[1, 1], [5, 1], [6, 7], [6, 29], [7, 23], [7, 28], [7, 29], [8, 6], [8, 30], [10, 8], [11, 1], [12, 8], [12, 9], [12, 25]];

export function feriadosDePeru(a: number): string[] {
    const domingo = pascua(a);
    return [...FIJOS.map(([m, d]) => texto(fecha(a, m, d))), texto(sumarDias(domingo, -3)), texto(sumarDias(domingo, -2))].sort();
}

export function esDiaHabil(dia: string): boolean {
    const d = leer(dia);
    const semana = d.getUTCDay();
    return semana !== 0 && semana !== 6 && !feriadosDePeru(d.getUTCFullYear()).includes(texto(d));
}

/** La fecha en que se cumplen `dias` días hábiles, contando desde el día siguiente a `desde`. */
export function sumarDiasHabiles(desde: string, dias: number): string {
    let d = leer(desde);
    let faltan = Math.max(0, Math.floor(dias));
    while (faltan > 0) {
        d = sumarDias(d, 1);
        if (esDiaHabil(texto(d))) faltan--;
    }
    return texto(d);
}

/** Días hábiles que van de hoy a la fecha límite (sin contar hoy); negativo si ya pasó. */
export function diasHabilesHasta(hoy: string, limite: string): number {
    const [desde, hasta, signo] = hoy <= limite ? [hoy, limite, 1] : [limite, hoy, -1];
    let cuantos = 0;
    for (let d = sumarDias(leer(desde), 1); texto(d) <= hasta; d = sumarDias(d, 1)) if (esDiaHabil(texto(d))) cuantos++;
    return cuantos * signo;
}

export type EstadoDeEntrega = 'esperando_pago' | 'en_curso' | 'por_vencer' | 'vence_hoy' | 'atrasado' | 'entregado';

export interface DatosDeProyecto {
    amount: number;
    includesIgv: boolean;
    /** Porcentaje que se paga al inicio (100 = todo por adelantado). */
    upfrontPercent: number;
    /** Fecha del primer pago: desde ahí corre el plazo. */
    startDate: string | null;
    businessDays: number;
    /** Fecha límite escrita a mano; sin ella se calcula. */
    dueDate: string | null;
    deliveredAt: string | null;
}

export interface SituacionDeProyecto {
    total: Importe;
    /** Lo que se paga al inicio, con IGV. */
    inicial: number;
    pagado: number;
    saldo: number;
    /** Lo que ya toca cobrar: el pago inicial mientras no se entregue; todo el saldo una vez entregado. */
    porCobrarAhora: number;
    fechaLimite: string | null;
    /** Días hábiles que quedan (negativo: de atraso). */
    diasHabiles: number | null;
    entrega: EstadoDeEntrega;
    entregadoATiempo: boolean | null;
    /** Falta entregar o falta cobrar. */
    abierto: boolean;
}

export function situacionDeProyecto(p: DatosDeProyecto, pagado: number, hoy: string): SituacionDeProyecto {
    const total = desglosarIgv(p.amount, p.includesIgv);
    const inicial = redondear((total.total * Number(p.upfrontPercent)) / 100);
    const cobrado = redondear(Number(pagado) || 0);
    const saldo = Math.max(0, redondear(total.total - cobrado));
    const fechaLimite = p.dueDate || (p.startDate ? sumarDiasHabiles(p.startDate, p.businessDays) : null);
    const entregado = !!p.deliveredAt;
    const diasHabiles = fechaLimite && !entregado ? diasHabilesHasta(hoy, fechaLimite) : null;
    const entrega: EstadoDeEntrega = entregado ? 'entregado'
        : !fechaLimite ? 'esperando_pago'
            : hoy > fechaLimite ? 'atrasado'
                : hoy === fechaLimite ? 'vence_hoy'
                    : diasHabiles! <= DIAS_HABILES_DE_AVISO ? 'por_vencer' : 'en_curso';
    return {
        total,
        inicial,
        pagado: cobrado,
        saldo,
        porCobrarAhora: entregado ? saldo : Math.max(0, redondear(inicial - cobrado)),
        fechaLimite,
        diasHabiles,
        entrega,
        entregadoATiempo: entregado && fechaLimite ? p.deliveredAt!.slice(0, 10) <= fechaLimite : null,
        abierto: !entregado || saldo > 0,
    };
}
