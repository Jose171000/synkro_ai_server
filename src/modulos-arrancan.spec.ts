import 'reflect-metadata';
import { getRepositoryToken } from '@nestjs/typeorm';
import { SectionAccessGuard } from './common/guards/section-access.guard';
import { User } from './users/entities/user.entity';

// La configuración de la app valida estas variables al cargarla: aquí solo se necesita el árbol de módulos.
process.env.CREDENTIALS_ENCRYPTION_KEY ||= Buffer.alloc(32, 1).toString('base64');
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { AppModule } = require('./app.module');

/**
 * Un módulo cuyo controlador usa `SectionAccessGuard` tiene que registrar el repositorio de `User` (la guarda lee al usuario en cada
 * petición). Si falta, Nest no puede armar el módulo y el servidor entero no arranca, y las pruebas que arman los servicios a mano
 * no lo ven. Esta prueba recorre todos los módulos de la aplicación.
 */
const importsDe = (m: any): any[] => (Reflect.getMetadata('imports', m?.module ?? m) ?? []).filter(Boolean);
const claseDe = (m: any) => m?.module ?? m;

function todosLosModulos(raiz: any): any[] {
    const vistos = new Set<any>();
    const cola = [raiz];
    while (cola.length) {
        const m = cola.pop();
        const c = claseDe(m);
        if (!c || vistos.has(c) || typeof c !== 'function') continue;
        vistos.add(c);
        cola.push(...importsDe(m));
    }
    return [...vistos];
}

const registrados = (m: any) => (Reflect.getMetadata('imports', m) ?? []).flatMap((i: any) => (i?.providers ?? []).map((p: any) => p?.provide));
const usaLaGuarda = (controlador: any) => {
    const guardas = (alvo: any) => (Reflect.getMetadata('__guards__', alvo) ?? []) as any[];
    const deLaClase = guardas(controlador).includes(SectionAccessGuard);
    const deMetodos = Object.getOwnPropertyNames(controlador.prototype).some((n) => typeof controlador.prototype[n] === 'function' && guardas(controlador.prototype[n]).includes(SectionAccessGuard));
    return deLaClase || deMetodos;
};

describe('los módulos con controladores de sección registran lo que sus guardas necesitan', () => {
    it('SectionAccessGuard necesita el repositorio de User en el módulo del controlador', () => {
        const faltan = todosLosModulos(AppModule)
            .filter((m) => ((Reflect.getMetadata('controllers', m) ?? []) as any[]).some(usaLaGuarda))
            .filter((m) => !registrados(m).includes(getRepositoryToken(User)))
            .map((m) => m.name);
        expect(faltan).toEqual([]);
    });
});
