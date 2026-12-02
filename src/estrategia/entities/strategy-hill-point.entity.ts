import { Column, Entity, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import { Store } from '../../stores/entities/store.entity';
import { StrategyProject } from './strategy-project.entity';

/**
 * Un punto del gráfico de colina de un proyecto: una parte del trabajo y en qué momento va. De 0 a 50 se está descubriendo cómo
 * hacerlo (cuesta arriba) y de 50 a 100 ya se sabe y se está ejecutando (cuesta abajo). Lo mueve el equipo de Synkro.
 */
@Entity('strategy_hill_points')
export class StrategyHillPoint {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @ManyToOne(() => Store, { onDelete: 'CASCADE', nullable: false })
    store: Store;

    @ManyToOne(() => StrategyProject, { onDelete: 'CASCADE', nullable: false })
    project: StrategyProject;

    @Column({ type: 'varchar', length: 60 })
    label: string;

    /** 0 a 100. */
    @Column({ type: 'smallint' })
    position: number;

    @Column({ type: 'smallint', default: 0 })
    sort: number;
}
