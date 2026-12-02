import { Column, CreateDateColumn, Entity, ManyToOne, PrimaryGeneratedColumn, Unique } from 'typeorm';
import { Store } from '../../stores/entities/store.entity';
import { User } from '../../users/entities/user.entity';
import { StrategyProject } from './strategy-project.entity';

/** Una pregunta que se hace sola cada semana a quienes llevan un proyecto (equipo y cliente) y que cada uno contesta en el espacio. */
@Entity('strategy_checkins')
export class StrategyCheckin {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @ManyToOne(() => Store, { onDelete: 'CASCADE', nullable: false })
    store: Store;

    @ManyToOne(() => StrategyProject, { onDelete: 'CASCADE', nullable: false })
    project: StrategyProject;

    @Column({ type: 'varchar', length: 200 })
    question: string;

    /** Día de la semana en que se pregunta: 1 = lunes … 7 = domingo. */
    @Column({ type: 'smallint' })
    weekday: number;

    /** Hasta qué ronda ya se mandó el aviso por correo (la fecha de la ronda), para no repetirlo. */
    @Column({ type: 'varchar', length: 10, nullable: true })
    lastRound: string | null;

    @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
    createdBy: User | null;

    @CreateDateColumn({ type: 'timestamptz' })
    createdAt: Date;
}

/** Lo que una persona contestó en una ronda. Una por persona y ronda: si vuelve a contestar, se cambia. */
@Entity('strategy_checkin_answers')
@Unique('UQ_strategy_checkin_answers_ronda', ['checkin', 'author', 'round'])
export class StrategyCheckinAnswer {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @ManyToOne(() => StrategyCheckin, { onDelete: 'CASCADE', nullable: false })
    checkin: StrategyCheckin;

    @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
    author: User | null;

    @Column({ type: 'varchar', length: 10 })
    side: 'synkro' | 'cliente';

    /** La fecha de la ronda a la que responde. */
    @Column({ type: 'varchar', length: 10 })
    round: string;

    @Column({ type: 'text' })
    body: string;

    @CreateDateColumn({ type: 'timestamptz' })
    createdAt: Date;
}
