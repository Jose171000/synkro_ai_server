import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';
import { encryptedTextTransformer } from '../../common/crypto/encrypted-column.transformer';

/** La única cuenta de Google de la agencia: la que organiza todas las reuniones. */
@Entity('google_accounts')
export class GoogleAccount {
    @PrimaryGeneratedColumn('uuid')
    id: string;

    @Column({ type: 'varchar', length: 200 })
    email: string;

    /** Permiso de larga duración, cifrado en la base. Nunca sale por la API. */
    @Column({ type: 'text', transformer: encryptedTextTransformer })
    refreshToken: string;

    @Column({ type: 'uuid', nullable: true })
    connectedById: string | null;

    @CreateDateColumn({ type: 'timestamptz' })
    connectedAt: Date;
}
