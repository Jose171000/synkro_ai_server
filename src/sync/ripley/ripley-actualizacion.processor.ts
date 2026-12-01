import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { COLA_DE_ACTUALIZACION_RIPLEY, RipleyActualizacionService, TrabajoDeActualizacion, TrabajoDeRevision } from './ripley-actualizacion.service';

/** Cola propia: un envío a Ripley espera su turno de 16 minutos y no debe frenar el stock ni las publicaciones de otras tiendas. */
@Processor(COLA_DE_ACTUALIZACION_RIPLEY)
export class RipleyActualizacionProcessor extends WorkerHost {
    constructor(private readonly actualizacion: RipleyActualizacionService) {
        super();
    }

    process(job: Job<any>) {
        if (job.name === 'revisar') return this.actualizacion.revisar(job.data as TrabajoDeRevision);
        return this.actualizacion.ejecutar(job.data as TrabajoDeActualizacion);
    }
}
