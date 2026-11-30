import { ladoDe, mismoNombre, personaNombrada, quienEsQuien, quienesHablan } from './participantes';

const EQUIPO = [{ id: 'e1', nombre: 'José Reátegui' }, { id: 'e2', nombre: 'Luis Quispe' }];
const CLIENTE = [{ id: 'c1', nombre: 'Jose Reategui' }, { id: 'c2', nombre: 'Ana Pérez' }];

describe('quién es quién en la reunión', () => {
    it('reconoce el nombre con tildes distintas o un apellido de más', () => {
        expect(mismoNombre('jose Reátegui Torres', 'José Reátegui')).toBe(true);
        expect(mismoNombre('Luis', 'Luis Quispe')).toBe(true);
        expect(mismoNombre('Luis Ramos', 'Luis Quispe')).toBe(false);
        expect(mismoNombre('', 'Luis')).toBe(false);
    });

    it('un nombre que señala a dos personas no asigna a ninguna', () => {
        expect(personaNombrada('José', [...EQUIPO, { id: 'e3', nombre: 'José Díaz' }])).toBeNull();
        expect(personaNombrada('ana perez gomez', CLIENTE)?.id).toBe('c2');
    });

    it('la cuenta de la agencia y el equipo son de Synkro, aunque el nombre se repita en el cliente', () => {
        expect(ladoDe('Synkro Ai', EQUIPO, CLIENTE)).toBe('synkro');
        expect(ladoDe('jose Reátegui Torres', EQUIPO, CLIENTE)).toBe('synkro');
        expect(ladoDe('Ana Pérez', EQUIPO, CLIENTE)).toBe('cliente');
        expect(ladoDe('Invitado', EQUIPO, CLIENTE)).toBeNull();
    });

    it('le cuenta a la IA quién habla y de qué lado está', () => {
        const t = '[11:14] jose Reátegui Torres: Hola: ¿me oyes?\n[11:15] Ana Pérez: Sí\n[11:16] Synkro Ai: Bien';
        expect(quienesHablan(t)).toEqual(['jose Reátegui Torres', 'Ana Pérez', 'Synkro Ai']);
        const texto = quienEsQuien(t, EQUIPO, CLIENTE);
        expect(texto).toContain('- jose Reátegui Torres: equipo Synkro (la agencia)');
        expect(texto).toContain('- Ana Pérez: cliente');
        expect(texto).toContain('Personas del cliente: Jose Reategui, Ana Pérez.');
    });
});
