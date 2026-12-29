import path from 'path';
import { ApprovalService } from './approvals/approval.service';
import { buildApiServer } from './api/server';
import { businessGrowthService } from './modules/business-growth/business-growth.service';
import { hireAgentService } from './modules/hire-agent/hire-agent.service';
import { WhatsAppService } from './channels/whatsapp/whatsapp.service';
import { IWhatsAppProvider } from './channels/whatsapp/whatsapp.types';
import { env } from './config/env';
import { ConversationService } from './core/conversation/conversation.service';
import { CustomerService } from './core/customer/customer.service';
import { OrchestratorService } from './core/orchestrator/orchestrator.service';
import { whatsappVapiCallBridge } from './modules/vapi/whatsapp-calling.bridge';
import { NexoraRepository } from './database/repository';
import { DocumentService } from './documents/document.service';
import { MemoryService } from './memory/memory.service';
import { NotificationService } from './notifications/notification.service';
import { OpenClawService, CustomTurnExecutor } from './openclaw/openclaw.service';
import { setCvMatcherOpenClawService } from './tools/cv-ai-matcher.service';
import { autopilotService } from './tools/autopilot.service';
import { autonomousWorkerService } from './tools/autonomous-worker.service';
import { ProjectService } from './projects/project.service';
import { QueueService } from './queues/queue.service';
import { redisManager } from './queues/redis.connection';
import { TaskService } from './tasks/task.service';
import { logger } from './utils/logger';

export interface CreateNexoraApplicationOptions {
  useInMemoryStores?: boolean;
  whatsappProvider?: IWhatsAppProvider;
  openclawExecutor?: CustomTurnExecutor;
  storageDir?: string;
  stateFilePath?: string;
}

export async function createNexoraApplication(options: CreateNexoraApplicationOptions = {}) {
  const useInMemory = options.useInMemoryStores ?? env.NODE_ENV === 'test';
  const stateFilePath =
    options.stateFilePath ??
    (useInMemory
      ? undefined
      : path.resolve(
          process.cwd(),
          process.env.NEXORA_STATE_PATH || path.join('storage', 'nexora-repository.json'),
        ));

  const repository = new NexoraRepository({
    useInMemory: true,
    stateFilePath,
  });

  const whatsappService = new WhatsAppService(options.whatsappProvider);
  const openclawService = new OpenClawService(undefined, options.openclawExecutor);
  openclawService.bindPaidAccountChecker(async (customerId: string) => {
    const userUid = autonomousWorkerService.getSessionUserUid(customerId);
    const contact = autonomousWorkerService.getSessionRealContact(customerId);
    return repository.hasLoadedPaidAccount(customerId, userUid, contact?.email);
  });
  setCvMatcherOpenClawService(openclawService);
  autopilotService.bindRepository(repository);
  autopilotService.bindWhatsAppService(whatsappService);
  businessGrowthService.bindServices({ repository, whatsappService });
  const queueService = new QueueService({ useInMemoryDriver: useInMemory });

  const customerService = new CustomerService(repository);
  const conversationService = new ConversationService(repository, openclawService);
  const memoryService = new MemoryService(repository);
  const projectService = new ProjectService(repository);
  const taskService = new TaskService(repository, queueService);
  const documentService = new DocumentService(repository, {
    storageDir: options.storageDir,
    useInMemoryBlobs: useInMemory,
  });
  const approvalService = new ApprovalService(repository);
  const notificationService = new NotificationService(repository, whatsappService);

  const orchestratorService = new OrchestratorService(
    repository,
    whatsappService,
    openclawService,
    customerService,
    conversationService,
    memoryService,
    projectService,
    taskService,
    documentService,
    approvalService,
    notificationService,
    queueService,
  );

  orchestratorService.bindToWhatsAppGateway();
  whatsappService.onMetaCallEvent(async (evt) => {
    await whatsappVapiCallBridge.handleMetaCallEvent(evt);
  });

  const apiServer = await buildApiServer({
    repository,
    whatsappService,
    openclawService,
    customerService,
    conversationService,
    projectService,
    taskService,
    approvalService,
    documentService,
    queueService,
    orchestratorService,
  });

  return {
    apiServer,
    repository,
    whatsappService,
    openclawService,
    customerService,
    conversationService,
    memoryService,
    projectService,
    taskService,
    documentService,
    approvalService,
    notificationService,
    queueService,
    orchestratorService,
    async start() {
      if (!useInMemory) {
        const redisAvailable = await redisManager.healthCheck();
        if (redisAvailable) {
          queueService.startBullWorkers();
          logger.info('Connected to Redis and started BullMQ background workers');
        } else {
          if (env.NODE_ENV === 'production') {
            throw new Error('Redis connection required in production mode');
          }
          logger.warn(
            'Redis is not running locally on port 6379; falling back to in-process resilient queue worker for local development.',
          );
          queueService.setInMemoryMode(true);
          await redisManager.close();
        }
      }
      await whatsappService.start();
      autopilotService.startScheduler();
      hireAgentService.startScheduler();
      businessGrowthService.startScheduler();
      await apiServer.listen({ host: env.HOST, port: env.PORT });
      logger.info(
        {
          host: env.HOST,
          port: env.PORT,
          aiEngine: 'gemini-direct',
          whatsappProvider: whatsappService.getProviderName(),
        },
        'Nexora AI Multi-Tenant WhatsApp Workforce Platform started successfully',
      );
    },
    async stop() {
      logger.info('Initiating graceful shutdown of Nexora AI...');
      autopilotService.stopScheduler();
      hireAgentService.stopScheduler();
      businessGrowthService.stopScheduler();
      repository.flushState();
      await whatsappService.stop();
      await openclawService.getClient().disconnect();
      await queueService.close();
      await redisManager.close();
      await apiServer.close();
      logger.info('Nexora AI shutdown complete.');
    },
  };
}

if (require.main === module) {
  createNexoraApplication()
    .then(async (app) => {
      const handleSignal = async (signal: string) => {
        logger.info({ signal }, 'Received OS termination signal');
        await app.stop();
        process.exit(0);
      };

      process.on('SIGINT', () => void handleSignal('SIGINT'));
      process.on('SIGTERM', () => void handleSignal('SIGTERM'));

      await app.start();
    })
    .catch((err) => {
      logger.fatal({ err }, 'Fatal error during Nexora AI startup');
      process.exit(1);
    });
}
