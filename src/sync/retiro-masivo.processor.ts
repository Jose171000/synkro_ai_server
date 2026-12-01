import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { COLA_DE_RETIRO, DatosDelTrabajo, RetiroMasivoService } from './retiro-masivo.service';

/** El retiro masivo puede tardar muchos minutos: va en su propia cola para no frenar el stock ni las publicaciones de otras tiendas. */
@Processor(COLA_DE_RETIRO)
export class RetiroMasivoProcessor extends WorkerHost {
    constructor(private readonly retiro: RetiroMasivoService) {
        super();
    }

    process(job: Job<DatosDelTrabajo>) {
        return this.retiro.ejecutar(job.data, (avance) => job.updateProgress({ ...avance }));
    }
}
