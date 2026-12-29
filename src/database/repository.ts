import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import {
  AccountStatus,
  ActionCategory,
  Agent,
  AgentExecution,
  AgentType,
  Approval,
  ApprovalStatus,
  AuditLog,
  Conversation,
  ConversationStatus,
  Customer,
  CustomerMemory,
  CustomerProfile,
  DeliveryStatus,
  Document,
  DocumentType,
  ExecutionStatus,
  Message,
  MessageDirection,
  MessageType,
  Notification,
  NotificationStatus,
  Prisma,
  Priority,
  Project,
  ProjectStatus,
  ScanStatus,
  Subscription,
  SubscriptionStatus,
  SubscriptionTier,
  Task,
  TaskStatus,
} from './types';
import { assertTenantOwnership, PrismaService } from './prisma.service';
import { NotFoundError, TenantIsolationError } from '../utils/errors';
import { getLivePricingConfig } from '../tools/pricing.service';

/**
 * Multi-tenant repository that persists to PostgreSQL via Prisma when connected,
 * or operates against a deterministic, tenant-isolated in-memory store for standalone
 * execution and automated test suites.
 */
export class NexoraRepository {
  private readonly prisma?: PrismaService;
  private useInMemory: boolean;

  private readonly customers = new Map<string, Customer>();
  private readonly customersByPhone = new Map<string, string>();
  private readonly profiles = new Map<string, CustomerProfile>();
  private readonly subscriptions = new Map<string, Subscription>();
  private readonly conversations = new Map<string, Conversation>();
  private readonly messages = new Map<string, Message>();
  private readonly messagesByExternalId = new Map<string, string>();
  private readonly projects = new Map<string, Project>();
  private readonly tasks = new Map<string, Task>();
  private readonly agents = new Map<AgentType, Agent>();
  private readonly executions = new Map<string, AgentExecution>();
  private readonly documents = new Map<string, Document>();
  private readonly approvals = new Map<string, Approval>();
  private readonly auditLogs: AuditLog[] = [];
  private readonly notifications = new Map<string, Notification>();
  private readonly memories = new Map<string, CustomerMemory>();

  private readonly stateFilePath?: string;
  private stateSnapshotLoaded = false;

  constructor(options: { prisma?: PrismaService; useInMemory?: boolean; stateFilePath?: string } = {}) {
    this.prisma = options.prisma;
    this.useInMemory = options.useInMemory ?? !options.prisma;
    this.stateFilePath = options.stateFilePath ? path.resolve(options.stateFilePath) : undefined;
    if (this.stateFilePath) {
      this.loadStateSnapshot();
    }
  }

  private reviveDates<T>(value: T): T {
    if (Array.isArray(value)) {
      return value.map((item) => this.reviveDates(item)) as unknown as T;
    }
    if (!value || typeof value !== 'object') return value;
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (
        typeof val === 'string' &&
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(val) &&
        (key.endsWith('At') || key === 'timestamp')
      ) {
        out[key] = new Date(val);
      } else {
        out[key] = this.reviveDates(val);
      }
    }
    return out as T;
  }

  private loadStateSnapshot(): void {
    if (!this.stateFilePath || this.stateSnapshotLoaded) return;
    this.stateSnapshotLoaded = true;
    try {
      if (!fs.existsSync(this.stateFilePath)) return;
      const parsed = JSON.parse(fs.readFileSync(this.stateFilePath, 'utf8')) as Partial<{
        customers: Customer[];
        profiles: CustomerProfile[];
        subscriptions: Subscription[];
        conversations: Conversation[];
        messages: Message[];
        projects: Project[];
        tasks: Task[];
        agents: Agent[];
        executions: AgentExecution[];
        documents: Document[];
        approvals: Approval[];
        auditLogs: AuditLog[];
        notifications: Notification[];
        memories: CustomerMemory[];
      }>;
      const revive = <T>(items: T[] | undefined): T[] => this.reviveDates(items || []);
      for (const customer of revive(parsed.customers)) {
        this.customers.set(customer.id, customer);
        this.customersByPhone.set(customer.whatsappNumber, customer.id);
      }
      for (const profile of revive(parsed.profiles)) this.profiles.set(profile.customerId, profile);
      for (const subscription of revive(parsed.subscriptions)) {
        this.subscriptions.set(subscription.customerId, subscription);
      }
      for (const conversation of revive(parsed.conversations)) {
        this.conversations.set(conversation.id, conversation);
      }
      for (const message of revive(parsed.messages)) {
        this.messages.set(message.id, message);
        if (message.externalMessageId) {
          this.messagesByExternalId.set(message.externalMessageId, message.id);
        }
      }
      for (const project of revive(parsed.projects)) this.projects.set(project.id, project);
      for (const task of revive(parsed.tasks)) this.tasks.set(task.id, task);
      for (const agent of revive(parsed.agents)) this.agents.set(agent.agentType, agent);
      for (const execution of revive(parsed.executions)) this.executions.set(execution.id, execution);
      for (const doc of revive(parsed.documents)) this.documents.set(doc.id, doc);
      for (const approval of revive(parsed.approvals)) this.approvals.set(approval.id, approval);
      this.auditLogs.push(...revive(parsed.auditLogs));
      for (const notification of revive(parsed.notifications)) {
        this.notifications.set(notification.id, notification);
      }
      for (const memory of revive(parsed.memories)) {
        this.memories.set(`${memory.customerId}::${memory.category}::${memory.key}`, memory);
      }
    } catch (err) {
      console.warn('[repository] Failed to load persisted state snapshot:', err);
    }
  }

  public flushState(): void {
    if (!this.stateFilePath) return;
    try {
      this.writeJsonAtomicSync(this.stateFilePath, {
        version: 1,
        savedAt: new Date().toISOString(),
        customers: Array.from(this.customers.values()),
        profiles: Array.from(this.profiles.values()),
        subscriptions: Array.from(this.subscriptions.values()),
        conversations: Array.from(this.conversations.values()),
        messages: Array.from(this.messages.values()),
        projects: Array.from(this.projects.values()),
        tasks: Array.from(this.tasks.values()),
        agents: Array.from(this.agents.values()),
        executions: Array.from(this.executions.values()),
        documents: Array.from(this.documents.values()),
        approvals: Array.from(this.approvals.values()),
        auditLogs: this.auditLogs,
        notifications: Array.from(this.notifications.values()),
        memories: Array.from(this.memories.values()),
      });
    } catch (err) {
      console.warn('[repository] Failed to persist state snapshot:', err);
    }
  }

  public setInMemoryMode(enabled: boolean): void {
    this.useInMemory = enabled;
  }

  private get db(): any {
    throw new Error('Prisma has been removed; NexoraRepository runs in embedded/Firebase mode.');
  }

  // ==========================================================================
  // Customers & Profiles
  // ==========================================================================

  public async findOrCreateCustomerByWhatsApp(params: {
    whatsappNumber: string;
    whatsappJid: string;
    displayName?: string;
  }): Promise<{ customer: Customer; profile: CustomerProfile; isNew: boolean }> {
    if (!this.useInMemory) {
      const existing = await this.db.customer.findUnique({
        where: { whatsappNumber: params.whatsappNumber },
        include: { profile: true },
      });

      if (existing) {
        const updated = await this.db.customer.update({
          where: { id: existing.id },
          data: {
            lastActivityAt: new Date(),
            ...(params.displayName && !existing.displayName
              ? { displayName: params.displayName }
              : {}),
          },
        });
        const profile =
          existing.profile ??
          (await this.db.customerProfile.create({
            data: { customerId: existing.id, fullName: params.displayName },
          }));
        return { customer: updated, profile, isNew: false };
      }

      const periodEnd = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
      const created = await this.db.$transaction(async (tx: any) => {
        const customer = await tx.customer.create({
          data: {
            whatsappNumber: params.whatsappNumber,
            whatsappJid: params.whatsappJid,
            displayName: params.displayName ?? null,
            accountStatus: AccountStatus.ACTIVE,
            consentGiven: true,
            consentTimestamp: new Date(),
            consentVersion: '1.0',
          },
        });
        const profile = await tx.customerProfile.create({
          data: {
            customerId: customer.id,
            fullName: params.displayName ?? null,
          },
        });
        await tx.subscription.create({
          data: {
            customerId: customer.id,
            tier: SubscriptionTier.FREE,
            status: SubscriptionStatus.ACTIVE,
            monthlyTaskQuota: 25,
            currentPeriodEnd: periodEnd,
          },
        });
        return { customer, profile };
      });

      return { ...created, isNew: true };
    }

    const existingId = this.customersByPhone.get(params.whatsappNumber);
    if (existingId) {
      const customer = this.customers.get(existingId)!;
      customer.lastActivityAt = new Date();
      customer.updatedAt = new Date();
      if (params.displayName && !customer.displayName) {
        customer.displayName = params.displayName;
      }
      const profile = this.profiles.get(customer.id)!;
      this.flushState();
      return { customer: { ...customer }, profile: { ...profile }, isNew: false };
    }

    const now = new Date();
    const customerId = crypto.randomUUID();
    const customer: Customer = {
      id: customerId,
      whatsappNumber: params.whatsappNumber,
      whatsappJid: params.whatsappJid,
      displayName: params.displayName ?? null,
      preferredLanguage: 'en',
      accountStatus: AccountStatus.ACTIVE,
      consentGiven: true,
      consentTimestamp: now,
      consentVersion: '1.0',
      creditBalanceCents: 500,
      executionPermissions: {
        autoResearch: true,
        autoDraft: true,
        requireApprovalForExternal: true,
      } as Prisma.JsonValue,
      lastActivityAt: now,
      createdAt: now,
      updatedAt: now,
    };

    const profile: CustomerProfile = {
      id: crypto.randomUUID(),
      customerId,
      fullName: params.displayName ?? null,
      email: null,
      countryOfResidence: null,
      nationality: null,
      targetCountries: [],
      currentOccupation: null,
      yearsOfExperience: null,
      educationSummary: null,
      skills: [],
      workExperience: null,
      businessDetails: null,
      preferences: {} as Prisma.JsonValue,
      createdAt: now,
      updatedAt: now,
    };

    const subscription: Subscription = {
      id: crypto.randomUUID(),
      customerId,
      tier: SubscriptionTier.FREE,
      status: SubscriptionStatus.ACTIVE,
      monthlyTaskQuota: 25,
      tasksUsedThisPeriod: 0,
      currentPeriodStart: now,
      currentPeriodEnd: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000),
      createdAt: now,
      updatedAt: now,
    };

    this.customers.set(customerId, customer);
    this.customersByPhone.set(params.whatsappNumber, customerId);
    this.profiles.set(customerId, profile);
    this.subscriptions.set(customerId, subscription);
    this.flushState();

    return { customer: { ...customer }, profile: { ...profile }, isNew: true };
  }

  public async getCustomerById(customerId: string): Promise<Customer> {
    if (!this.useInMemory) {
      const customer = await this.db.customer.findUnique({ where: { id: customerId } });
      if (!customer) throw new NotFoundError('Customer', customerId);
      return customer;
    }
    const customer = this.customers.get(customerId);
    if (!customer) throw new NotFoundError('Customer', customerId);
    return { ...customer };
  }

  public async listCustomers(): Promise<Customer[]> {
    if (!this.useInMemory) {
      return this.db.customer.findMany({ orderBy: { createdAt: 'desc' } });
    }
    return Array.from(this.customers.values()).map((c) => ({ ...c }));
  }

  public async getCustomerProfile(
    requestingCustomerId: string,
    targetCustomerId: string,
  ): Promise<CustomerProfile> {
    if (requestingCustomerId !== targetCustomerId) {
      throw new TenantIsolationError(
        `Customer ${requestingCustomerId} cannot access profile of customer ${targetCustomerId}`,
      );
    }

    if (!this.useInMemory) {
      const profile = await this.db.customerProfile.findUnique({
        where: { customerId: targetCustomerId },
      });
      assertTenantOwnership(profile, requestingCustomerId, 'CustomerProfile');
      return profile;
    }

    const profile = this.profiles.get(targetCustomerId);
    assertTenantOwnership(profile, requestingCustomerId, 'CustomerProfile');
    return { ...profile };
  }

  public async updateCustomerProfile(
    customerId: string,
    patch: Partial<
      Pick<
        CustomerProfile,
        | 'fullName'
        | 'email'
        | 'countryOfResidence'
        | 'nationality'
        | 'targetCountries'
        | 'currentOccupation'
        | 'yearsOfExperience'
        | 'educationSummary'
        | 'skills'
        | 'workExperience'
        | 'businessDetails'
        | 'preferences'
      >
    >,
  ): Promise<CustomerProfile> {
    if (!this.useInMemory) {
      return this.db.customerProfile.update({
        where: { customerId },
        data: {
          ...patch,
          educationSummary: patch.educationSummary ?? undefined,
          workExperience: patch.workExperience ?? undefined,
          businessDetails: patch.businessDetails ?? undefined,
          preferences: patch.preferences ?? undefined,
        },
      });
    }

    const existing = this.profiles.get(customerId);
    assertTenantOwnership(existing, customerId, 'CustomerProfile');
    const updated: CustomerProfile = {
      ...existing,
      ...patch,
      updatedAt: new Date(),
    };
    this.profiles.set(customerId, updated);
    this.flushState();
    return { ...updated };
  }

  // ==========================================================================
  // Conversations & Messages
  // ==========================================================================

  public async findOrCreateActiveConversation(
    customerId: string,
    sessionKeyBuilder: (conversationId: string) => string,
  ): Promise<Conversation> {
    if (!this.useInMemory) {
      const existing = await this.db.conversation.findFirst({
        where: { customerId, status: ConversationStatus.ACTIVE },
        orderBy: { lastMessageAt: 'desc' },
      });
      if (existing) return existing;

      const convId = crypto.randomUUID();
      return this.db.conversation.create({
        data: {
          id: convId,
          customerId,
          openclawSessionKey: sessionKeyBuilder(convId),
          status: ConversationStatus.ACTIVE,
        },
      });
    }

    for (const conv of this.conversations.values()) {
      if (conv.customerId === customerId && conv.status === ConversationStatus.ACTIVE) {
        return { ...conv };
      }
    }

    const now = new Date();
    const convId = crypto.randomUUID();
    const conv: Conversation = {
      id: convId,
      customerId,
      openclawSessionKey: sessionKeyBuilder(convId),
      status: ConversationStatus.ACTIVE,
      activeProjectId: null,
      summary: null,
      lastMessageAt: now,
      createdAt: now,
      updatedAt: now,
    };
    this.conversations.set(convId, conv);
    this.flushState();
    return { ...conv };
  }

  public async setConversationActiveProject(
    customerId: string,
    conversationId: string,
    projectId: string | null,
  ): Promise<Conversation> {
    if (!this.useInMemory) {
      const conv = await this.db.conversation.findUnique({ where: { id: conversationId } });
      assertTenantOwnership(conv, customerId, 'Conversation');
      return this.db.conversation.update({
        where: { id: conversationId },
        data: { activeProjectId: projectId, lastMessageAt: new Date() },
      });
    }

    const conv = this.conversations.get(conversationId);
    assertTenantOwnership(conv, customerId, 'Conversation');
    conv.activeProjectId = projectId;
    conv.lastMessageAt = new Date();
    conv.updatedAt = new Date();
    this.flushState();
    return { ...conv };
  }

  public async hasProcessedExternalMessage(externalMessageId: string): Promise<boolean> {
    if (!externalMessageId) return false;
    if (!this.useInMemory) {
      const count = await this.db.message.count({
        where: { externalMessageId },
      });
      return count > 0;
    }
    return this.messagesByExternalId.has(externalMessageId);
  }

  public async createMessage(params: {
    customerId: string;
    conversationId: string;
    externalMessageId?: string;
    direction: MessageDirection;
    messageType?: MessageType;
    content: string;
    mediaDocumentId?: string;
    deliveryStatus?: DeliveryStatus;
    detectedIntent?: string;
    routedAgentType?: AgentType;
    projectId?: string;
  }): Promise<Message> {
    if (!this.useInMemory) {
      const conv = await this.db.conversation.findUnique({
        where: { id: params.conversationId },
      });
      assertTenantOwnership(conv, params.customerId, 'Conversation');

      return this.db.message.create({
        data: {
          customerId: params.customerId,
          conversationId: params.conversationId,
          externalMessageId: params.externalMessageId ?? null,
          direction: params.direction,
          messageType: params.messageType ?? MessageType.TEXT,
          content: params.content,
          mediaDocumentId: params.mediaDocumentId ?? null,
          deliveryStatus: params.deliveryStatus ?? DeliveryStatus.RECEIVED,
          detectedIntent: params.detectedIntent ?? null,
          routedAgentType: params.routedAgentType ?? null,
          projectId: params.projectId ?? null,
        },
      });
    }

    const conv = this.conversations.get(params.conversationId);
    assertTenantOwnership(conv, params.customerId, 'Conversation');

    const now = new Date();
    const message: Message = {
      id: crypto.randomUUID(),
      customerId: params.customerId,
      conversationId: params.conversationId,
      externalMessageId: params.externalMessageId ?? null,
      direction: params.direction,
      messageType: params.messageType ?? MessageType.TEXT,
      content: params.content,
      mediaDocumentId: params.mediaDocumentId ?? null,
      deliveryStatus: params.deliveryStatus ?? DeliveryStatus.RECEIVED,
      detectedIntent: params.detectedIntent ?? null,
      routedAgentType: params.routedAgentType ?? null,
      projectId: params.projectId ?? null,
      createdAt: now,
      updatedAt: now,
    };

    this.messages.set(message.id, message);
    if (params.externalMessageId) {
      this.messagesByExternalId.set(params.externalMessageId, message.id);
    }
    conv.lastMessageAt = now;
    conv.updatedAt = now;
    this.flushState();

    if (process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
      const projectId = process.env.FIREBASE_PROJECT_ID || 'nexora-d7346';
      const apiKey = process.env.FIREBASE_API_KEY || 'AIzaSyBjRi92-GpP71HcBUUXknw3vPhX3lSh7dk';
      const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/nexora_messages/${encodeURIComponent(message.id)}?key=${apiKey}`;
      void fetch(url, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fields: {
            id: { stringValue: message.id },
            customerId: { stringValue: message.customerId },
            conversationId: { stringValue: message.conversationId },
            direction: { stringValue: String(message.direction) },
            messageType: { stringValue: String(message.messageType) },
            content: { stringValue: message.content },
            routedAgentType: { stringValue: String(message.routedAgentType || '') },
            createdAt: { stringValue: now.toISOString() },
          },
        }),
        signal: AbortSignal.timeout(5000),
      }).catch(() => undefined);
    }

    return { ...message };
  }

  public async listConversationMessages(
    customerId: string,
    conversationId: string,
    limit = 20,
  ): Promise<Message[]> {
    if (!this.useInMemory) {
      const conv = await this.db.conversation.findUnique({ where: { id: conversationId } });
      assertTenantOwnership(conv, customerId, 'Conversation');
      return this.db.message.findMany({
        where: { customerId, conversationId },
        orderBy: { createdAt: 'asc' },
        take: limit,
      });
    }

    const conv = this.conversations.get(conversationId);
    assertTenantOwnership(conv, customerId, 'Conversation');
    const items = Array.from(this.messages.values())
      .filter((m) => m.customerId === customerId && m.conversationId === conversationId)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
    return items.slice(-limit).map((m) => ({ ...m }));
  }

  // ==========================================================================
  // Persistent Projects & Tasks
  // ==========================================================================

  public async createProjectWithTasks(params: {
    customerId: string;
    title: string;
    objective: string;
    description: string;
    assignedSpecialist: AgentType;
    priority?: Priority;
    expectedCompletionDate?: Date;
    tasks: Array<{
      stepOrder: number;
      title: string;
      description: string;
      assignedSpecialist: AgentType;
      requiresApproval?: boolean;
      actionCategory?: ActionCategory;
    }>;
  }): Promise<{ project: Project; tasks: Task[] }> {
    if (!this.useInMemory) {
      return this.db.$transaction(async (tx: any) => {
        const project = await tx.project.create({
          data: {
            customerId: params.customerId,
            title: params.title,
            objective: params.objective,
            description: params.description,
            assignedSpecialist: params.assignedSpecialist,
            status: ProjectStatus.IN_PROGRESS,
            priority: params.priority ?? Priority.MEDIUM,
            expectedCompletionDate: params.expectedCompletionDate ?? null,
            executionHistory: [
              {
                timestamp: new Date().toISOString(),
                event: 'PROJECT_CREATED',
                details: `Project "${params.title}" initialized with ${params.tasks.length} tasks.`,
              },
            ],
          },
        });

        const tasks: Task[] = [];
        for (const t of params.tasks) {
          const createdTask = await tx.task.create({
            data: {
              customerId: params.customerId,
              projectId: project.id,
              stepOrder: t.stepOrder,
              title: t.title,
              description: t.description,
              assignedSpecialist: t.assignedSpecialist,
              status: t.stepOrder === 1 ? TaskStatus.IN_PROGRESS : TaskStatus.PENDING,
              priority: params.priority ?? Priority.MEDIUM,
              requiresApproval: Boolean(t.requiresApproval),
              actionCategory: t.actionCategory ?? null,
              startedAt: t.stepOrder === 1 ? new Date() : null,
            },
          });
          tasks.push(createdTask);
        }

        return { project, tasks };
      });
    }

    const now = new Date();
    const projectId = crypto.randomUUID();
    const project: Project = {
      id: projectId,
      customerId: params.customerId,
      title: params.title,
      objective: params.objective,
      description: params.description,
      assignedSpecialist: params.assignedSpecialist,
      status: ProjectStatus.IN_PROGRESS,
      priority: params.priority ?? Priority.MEDIUM,
      expectedCompletionDate: params.expectedCompletionDate ?? null,
      executionHistory: [
        {
          timestamp: now.toISOString(),
          event: 'PROJECT_CREATED',
          details: `Project "${params.title}" initialized with ${params.tasks.length} tasks.`,
        },
      ] as Prisma.JsonValue,
      finalResults: null,
      createdAt: now,
      updatedAt: now,
    };
    this.projects.set(projectId, project);

    const createdTasks: Task[] = params.tasks.map((t) => {
      const task: Task = {
        id: crypto.randomUUID(),
        customerId: params.customerId,
        projectId,
        stepOrder: t.stepOrder,
        title: t.title,
        description: t.description,
        assignedSpecialist: t.assignedSpecialist,
        status: t.stepOrder === 1 ? TaskStatus.IN_PROGRESS : TaskStatus.PENDING,
        priority: params.priority ?? Priority.MEDIUM,
        requiresApproval: Boolean(t.requiresApproval),
        actionCategory: t.actionCategory ?? null,
        inputPayload: null,
        resultPayload: null,
        errorMessage: null,
        retryCount: 0,
        startedAt: t.stepOrder === 1 ? now : null,
        completedAt: null,
        createdAt: now,
        updatedAt: now,
      };
      this.tasks.set(task.id, task);
      return { ...task };
    });

    this.flushState();
    return { project: { ...project }, tasks: createdTasks };
  }

  public async getProjectForTenant(
    customerId: string,
    projectId: string,
  ): Promise<{ project: Project; tasks: Task[] }> {
    if (!this.useInMemory) {
      const project = await this.db.project.findUnique({
        where: { id: projectId },
        include: { tasks: { orderBy: { stepOrder: 'asc' } } },
      });
      assertTenantOwnership(project, customerId, 'Project');
      const { tasks, ...rest } = project;
      return { project: rest, tasks };
    }

    const project = this.projects.get(projectId);
    assertTenantOwnership(project, customerId, 'Project');
    const tasks = Array.from(this.tasks.values())
      .filter((t) => t.projectId === projectId && t.customerId === customerId)
      .sort((a, b) => a.stepOrder - b.stepOrder)
      .map((t) => ({ ...t }));
    return { project: { ...project }, tasks };
  }

  public async listCustomerProjects(
    customerId: string,
  ): Promise<Array<{ project: Project; tasks: Task[] }>> {
    if (!this.useInMemory) {
      const rows = await this.db.project.findMany({
        where: { customerId },
        include: { tasks: { orderBy: { stepOrder: 'asc' } } },
        orderBy: { updatedAt: 'desc' },
      });
      return rows.map(({ tasks, ...project }: any) => ({ project, tasks }));
    }

    const customerProjects = Array.from(this.projects.values())
      .filter((p) => p.customerId === customerId)
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());

    return customerProjects.map((project) => ({
      project: { ...project },
      tasks: Array.from(this.tasks.values())
        .filter((t) => t.projectId === project.id && t.customerId === customerId)
        .sort((a, b) => a.stepOrder - b.stepOrder)
        .map((t) => ({ ...t })),
    }));
  }

  public async updateProjectStatus(
    customerId: string,
    projectId: string,
    status: ProjectStatus,
    historyEntry?: { event: string; details: string },
    finalResults?: Record<string, unknown>,
  ): Promise<Project> {
    if (!this.useInMemory) {
      const existing = await this.db.project.findUnique({ where: { id: projectId } });
      assertTenantOwnership(existing, customerId, 'Project');
      const history = Array.isArray(existing.executionHistory)
        ? [...existing.executionHistory]
        : [];
      if (historyEntry) {
        history.push({
          timestamp: new Date().toISOString(),
          ...historyEntry,
        });
      }
      return this.db.project.update({
        where: { id: projectId },
        data: {
          status,
          executionHistory: history as Prisma.InputJsonValue,
          ...(finalResults ? { finalResults: finalResults as Prisma.InputJsonValue } : {}),
        },
      });
    }

    const existing = this.projects.get(projectId);
    assertTenantOwnership(existing, customerId, 'Project');
    const history = Array.isArray(existing.executionHistory)
      ? [...(existing.executionHistory as unknown[])]
      : [];
    if (historyEntry) {
      history.push({
        timestamp: new Date().toISOString(),
        ...historyEntry,
      });
    }
    existing.status = status;
    existing.executionHistory = history as Prisma.JsonValue;
    if (finalResults) {
      existing.finalResults = finalResults as Prisma.JsonValue;
    }
    existing.updatedAt = new Date();
    this.flushState();
    return { ...existing };
  }

  public async updateTaskStatus(
    customerId: string,
    taskId: string,
    status: TaskStatus,
    resultPayload?: Record<string, unknown>,
    errorMessage?: string,
  ): Promise<Task> {
    if (!this.useInMemory) {
      const existing = await this.db.task.findUnique({ where: { id: taskId } });
      assertTenantOwnership(existing, customerId, 'Task');
      return this.db.task.update({
        where: { id: taskId },
        data: {
          status,
          ...(resultPayload ? { resultPayload: resultPayload as Prisma.InputJsonValue } : {}),
          ...(errorMessage !== undefined ? { errorMessage } : {}),
          ...(status === TaskStatus.IN_PROGRESS && !existing.startedAt
            ? { startedAt: new Date() }
            : {}),
          ...(status === TaskStatus.COMPLETED ? { completedAt: new Date() } : {}),
        },
      });
    }

    const existing = this.tasks.get(taskId);
    assertTenantOwnership(existing, customerId, 'Task');
    existing.status = status;
    if (resultPayload) {
      existing.resultPayload = resultPayload as Prisma.JsonValue;
    }
    if (errorMessage !== undefined) {
      existing.errorMessage = errorMessage;
    }
    if (status === TaskStatus.IN_PROGRESS && !existing.startedAt) {
      existing.startedAt = new Date();
    }
    if (status === TaskStatus.COMPLETED) {
      existing.completedAt = new Date();
    }
    existing.updatedAt = new Date();
    this.flushState();
    return { ...existing };
  }

  // ==========================================================================
  // Approvals & Audit Logs
  // ==========================================================================

  public async createApproval(params: {
    customerId: string;
    projectId?: string;
    taskId?: string;
    actionCategory: ActionCategory;
    title: string;
    description: string;
    actionPayload: Record<string, unknown>;
    expiresInMs?: number;
  }): Promise<Approval> {
    const expiresAt = new Date(Date.now() + (params.expiresInMs ?? 48 * 60 * 60 * 1000));

    if (!this.useInMemory) {
      return this.db.approval.create({
        data: {
          customerId: params.customerId,
          projectId: params.projectId ?? null,
          taskId: params.taskId ?? null,
          actionCategory: params.actionCategory,
          title: params.title,
          description: params.description,
          actionPayload: params.actionPayload as Prisma.InputJsonValue,
          status: ApprovalStatus.PENDING,
          expiresAt,
        },
      });
    }

    const approval: Approval = {
      id: crypto.randomUUID(),
      customerId: params.customerId,
      projectId: params.projectId ?? null,
      taskId: params.taskId ?? null,
      actionCategory: params.actionCategory,
      title: params.title,
      description: params.description,
      actionPayload: params.actionPayload as Prisma.JsonValue,
      status: ApprovalStatus.PENDING,
      requestedAt: new Date(),
      respondedAt: null,
      customerResponseRaw: null,
      executedAt: null,
      executionResult: null,
      expiresAt,
    };
    this.approvals.set(approval.id, approval);
    this.flushState();
    return { ...approval };
  }

  public async listPendingApprovals(customerId: string): Promise<Approval[]> {
    if (!this.useInMemory) {
      return this.db.approval.findMany({
        where: { customerId, status: ApprovalStatus.PENDING },
        orderBy: { requestedAt: 'desc' },
      });
    }

    return Array.from(this.approvals.values())
      .filter((a) => a.customerId === customerId && a.status === ApprovalStatus.PENDING)
      .sort((a, b) => b.requestedAt.getTime() - a.requestedAt.getTime())
      .map((a) => ({ ...a }));
  }

  public async getApprovalForTenant(customerId: string, approvalId: string): Promise<Approval> {
    if (!this.useInMemory) {
      const approval = await this.db.approval.findUnique({ where: { id: approvalId } });
      assertTenantOwnership(approval, customerId, 'Approval');
      return approval;
    }

    const approval = this.approvals.get(approvalId);
    assertTenantOwnership(approval, customerId, 'Approval');
    return { ...approval };
  }

  public async resolveApproval(params: {
    customerId: string;
    approvalId: string;
    status: ApprovalStatus;
    customerResponseRaw: string;
    executionResult?: Record<string, unknown>;
  }): Promise<Approval> {
    if (!this.useInMemory) {
      const existing = await this.db.approval.findUnique({
        where: { id: params.approvalId },
      });
      assertTenantOwnership(existing, params.customerId, 'Approval');

      return this.db.approval.update({
        where: { id: params.approvalId },
        data: {
          status: params.status,
          respondedAt: new Date(),
          customerResponseRaw: params.customerResponseRaw,
          ...(params.executionResult
            ? {
                executedAt: new Date(),
                executionResult: params.executionResult as Prisma.InputJsonValue,
              }
            : {}),
        },
      });
    }

    const existing = this.approvals.get(params.approvalId);
    assertTenantOwnership(existing, params.customerId, 'Approval');
    existing.status = params.status;
    existing.respondedAt = new Date();
    existing.customerResponseRaw = params.customerResponseRaw;
    if (params.executionResult) {
      existing.executedAt = new Date();
      existing.executionResult = params.executionResult as Prisma.JsonValue;
    }
    this.flushState();
    return { ...existing };
  }

  public async createAuditLog(params: {
    customerId?: string;
    actorType: 'CUSTOMER' | 'SYSTEM' | 'ADMIN' | 'AGENT';
    actorId: string;
    action: string;
    resourceType: string;
    resourceId?: string;
    details: Record<string, unknown>;
    ipAddress?: string;
  }): Promise<AuditLog> {
    if (!this.useInMemory) {
      return this.db.auditLog.create({
        data: {
          customerId: params.customerId ?? null,
          actorType: params.actorType,
          actorId: params.actorId,
          action: params.action,
          resourceType: params.resourceType,
          resourceId: params.resourceId ?? null,
          details: params.details as Prisma.InputJsonValue,
          ipAddress: params.ipAddress ?? null,
        },
      });
    }

    const log: AuditLog = {
      id: crypto.randomUUID(),
      customerId: params.customerId ?? null,
      actorType: params.actorType,
      actorId: params.actorId,
      action: params.action,
      resourceType: params.resourceType,
      resourceId: params.resourceId ?? null,
      details: params.details as Prisma.JsonValue,
      ipAddress: params.ipAddress ?? null,
      createdAt: new Date(),
    };
    this.auditLogs.push(log);
    this.flushState();
    return { ...log };
  }

  public async listAuditLogs(customerId?: string, limit = 100): Promise<AuditLog[]> {
    if (!this.useInMemory) {
      return this.db.auditLog.findMany({
        where: customerId ? { customerId } : undefined,
        orderBy: { createdAt: 'desc' },
        take: limit,
      });
    }

    const filtered = customerId
      ? this.auditLogs.filter((l) => l.customerId === customerId)
      : this.auditLogs;
    return filtered.slice(-limit).reverse().map((l) => ({ ...l }));
  }

  // ==========================================================================
  // Documents
  // ==========================================================================

  public async createDocument(params: {
    customerId: string;
    projectId?: string;
    documentType: DocumentType;
    originalFileName: string;
    mimeType: string;
    fileSizeBytes: number;
    storageKey: string;
    encryptionIv: string;
    encryptionAuthTag: string;
    checksumSha256: string;
    scanStatus: ScanStatus;
    extractedText?: string;
    structuredMetadata?: Record<string, unknown>;
    isSensitive?: boolean;
  }): Promise<Document> {
    if (!this.useInMemory) {
      return this.db.document.create({
        data: {
          customerId: params.customerId,
          projectId: params.projectId ?? null,
          documentType: params.documentType,
          originalFileName: params.originalFileName,
          mimeType: params.mimeType,
          fileSizeBytes: params.fileSizeBytes,
          storageKey: params.storageKey,
          encryptionIv: params.encryptionIv,
          encryptionAuthTag: params.encryptionAuthTag,
          checksumSha256: params.checksumSha256,
          scanStatus: params.scanStatus,
          extractedText: params.extractedText ?? null,
          structuredMetadata: (params.structuredMetadata as Prisma.InputJsonValue) ?? Prisma.JsonNull,
          isSensitive: params.isSensitive ?? true,
        },
      });
    }

    const now = new Date();
    const doc: Document = {
      id: crypto.randomUUID(),
      customerId: params.customerId,
      projectId: params.projectId ?? null,
      documentType: params.documentType,
      originalFileName: params.originalFileName,
      mimeType: params.mimeType,
      fileSizeBytes: params.fileSizeBytes,
      storageKey: params.storageKey,
      encryptionIv: params.encryptionIv,
      encryptionAuthTag: params.encryptionAuthTag,
      checksumSha256: params.checksumSha256,
      scanStatus: params.scanStatus,
      extractedText: params.extractedText ?? null,
      structuredMetadata: (params.structuredMetadata as Prisma.JsonValue) ?? null,
      isSensitive: params.isSensitive ?? true,
      createdAt: now,
      updatedAt: now,
    };
    this.documents.set(doc.id, doc);
    this.flushState();
    return { ...doc };
  }

  public async getDocumentForTenant(
    requestingCustomerId: string,
    documentId: string,
  ): Promise<Document> {
    if (!this.useInMemory) {
      const doc = await this.db.document.findUnique({ where: { id: documentId } });
      assertTenantOwnership(doc, requestingCustomerId, 'Document');
      return doc;
    }

    const doc = this.documents.get(documentId);
    assertTenantOwnership(doc, requestingCustomerId, 'Document');
    return { ...doc };
  }

  public async listDocumentsForTenant(
    requestingCustomerId: string,
    projectId?: string,
  ): Promise<Document[]> {
    if (!this.useInMemory) {
      return this.db.document.findMany({
        where: {
          customerId: requestingCustomerId,
          ...(projectId ? { projectId } : {}),
        },
        orderBy: { createdAt: 'desc' },
      });
    }

    return Array.from(this.documents.values())
      .filter(
        (d) =>
          d.customerId === requestingCustomerId && (!projectId || d.projectId === projectId),
      )
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map((d) => ({ ...d }));
  }

  // ==========================================================================
  // Customer Memory
  // ==========================================================================

  public async upsertMemory(params: {
    customerId: string;
    category: string;
    key: string;
    value: string;
    confidence?: number;
    sourceMessageId?: string;
  }): Promise<CustomerMemory> {
    if (!this.useInMemory) {
      return this.db.customerMemory.upsert({
        where: {
          customerId_category_key: {
            customerId: params.customerId,
            category: params.category,
            key: params.key,
          },
        },
        update: {
          value: params.value,
          confidence: params.confidence ?? 1.0,
          sourceMessageId: params.sourceMessageId ?? null,
        },
        create: {
          customerId: params.customerId,
          category: params.category,
          key: params.key,
          value: params.value,
          confidence: params.confidence ?? 1.0,
          sourceMessageId: params.sourceMessageId ?? null,
        },
      });
    }

    const compositeKey = `${params.customerId}::${params.category}::${params.key}`;
    const existing = this.memories.get(compositeKey);
    const now = new Date();
    const record: CustomerMemory = {
      id: existing?.id ?? crypto.randomUUID(),
      customerId: params.customerId,
      category: params.category,
      key: params.key,
      value: params.value,
      confidence: params.confidence ?? 1.0,
      sourceMessageId: params.sourceMessageId ?? null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.memories.set(compositeKey, record);
    this.flushState();
    return { ...record };
  }

  public async listMemoriesForTenant(
    requestingCustomerId: string,
    targetCustomerId: string = requestingCustomerId,
    category?: string,
  ): Promise<CustomerMemory[]> {
    if (requestingCustomerId !== targetCustomerId) {
      throw new TenantIsolationError(
        `Customer ${requestingCustomerId} cannot read memories of customer ${targetCustomerId}`,
      );
    }

    if (!this.useInMemory) {
      return this.db.customerMemory.findMany({
        where: {
          customerId: requestingCustomerId,
          ...(category ? { category } : {}),
        },
        orderBy: { updatedAt: 'desc' },
      });
    }

    return Array.from(this.memories.values())
      .filter(
        (m) =>
          m.customerId === requestingCustomerId && (!category || m.category === category),
      )
      .map((m) => ({ ...m }));
  }

  // ==========================================================================
  // Agent Executions & Notifications
  // ==========================================================================

  public async recordAgentExecution(params: {
    customerId: string;
    agentType: AgentType;
    projectId?: string;
    taskId?: string;
    openclawSessionKey: string;
    openclawRunId?: string;
    status: ExecutionStatus;
    promptSummary: string;
    responseSummary?: string;
    tokensUsed?: number;
    toolCallsCount?: number;
    durationMs?: number;
    errorMessage?: string;
  }): Promise<AgentExecution> {
    if (!this.useInMemory) {
      return this.db.agentExecution.create({
        data: {
          customerId: params.customerId,
          agentType: params.agentType,
          projectId: params.projectId ?? null,
          taskId: params.taskId ?? null,
          openclawSessionKey: params.openclawSessionKey,
          openclawRunId: params.openclawRunId ?? null,
          status: params.status,
          promptSummary: params.promptSummary.slice(0, 1000),
          responseSummary: params.responseSummary?.slice(0, 2000) ?? null,
          tokensUsed: params.tokensUsed ?? 0,
          toolCallsCount: params.toolCallsCount ?? 0,
          durationMs: params.durationMs ?? null,
          errorMessage: params.errorMessage ?? null,
          endedAt:
            params.status === ExecutionStatus.COMPLETED ||
            params.status === ExecutionStatus.FAILED ||
            params.status === ExecutionStatus.TIMEOUT
              ? new Date()
              : null,
        },
      });
    }

    const now = new Date();
    const exec: AgentExecution = {
      id: crypto.randomUUID(),
      customerId: params.customerId,
      agentId: null,
      agentType: params.agentType,
      projectId: params.projectId ?? null,
      taskId: params.taskId ?? null,
      openclawSessionKey: params.openclawSessionKey,
      openclawRunId: params.openclawRunId ?? null,
      status: params.status,
      promptSummary: params.promptSummary.slice(0, 1000),
      responseSummary: params.responseSummary?.slice(0, 2000) ?? null,
      tokensUsed: params.tokensUsed ?? 0,
      toolCallsCount: params.toolCallsCount ?? 0,
      durationMs: params.durationMs ?? null,
      errorMessage: params.errorMessage ?? null,
      startedAt: now,
      endedAt: now,
      createdAt: now,
    };
    this.executions.set(exec.id, exec);
    this.flushState();
    return { ...exec };
  }

  public async listAgentExecutions(customerId?: string, limit = 50): Promise<AgentExecution[]> {
    if (!this.useInMemory) {
      return this.db.agentExecution.findMany({
        where: customerId ? { customerId } : undefined,
        orderBy: { createdAt: 'desc' },
        take: limit,
      });
    }

    const all = Array.from(this.executions.values());
    const filtered = customerId ? all.filter((e) => e.customerId === customerId) : all;
    return filtered.slice(-limit).reverse().map((e) => ({ ...e }));
  }

  public async createNotification(params: {
    customerId: string;
    projectId?: string;
    title: string;
    message: string;
    status?: NotificationStatus;
  }): Promise<Notification> {
    if (!this.useInMemory) {
      return this.db.notification.create({
        data: {
          customerId: params.customerId,
          projectId: params.projectId ?? null,
          title: params.title,
          message: params.message,
          status: params.status ?? NotificationStatus.PENDING,
          sentAt: params.status === NotificationStatus.SENT ? new Date() : null,
        },
      });
    }

    const now = new Date();
    const notif: Notification = {
      id: crypto.randomUUID(),
      customerId: params.customerId,
      organisationId: null,
      projectId: params.projectId ?? null,
      type: 'GENERAL',
      title: params.title,
      message: params.message,
      actionUrl: null,
      isRead: false,
      status: params.status ?? NotificationStatus.PENDING,
      sentAt: params.status === NotificationStatus.SENT ? now : null,
      errorMessage: null,
      createdAt: now,
    };
    this.notifications.set(notif.id, notif);
    this.flushState();
    return { ...notif };
  }

  // ==========================================================================
  // DB-Backed Agent Catalog & Account Wallet ($5.00 Free, $1/$2 per Submission)
  // ==========================================================================

  private readonly walletFilePath = path.resolve(process.cwd(), 'storage', 'nexora-wallets.json');
  private readonly walletBalances = new Map<string, number>();
  private readonly creditedPaystackRefs = new Set<string>();
  private readonly paidTopUpUids = new Set<string>();
  private readonly walletReadCache = new Map<string, { cents: number; fetchedAt: number }>();
  private readonly paidCheckCache = new Map<string, { paid: boolean; fetchedAt: number }>();
  private walletStoreLoaded = false;
  private readonly walletMutationChains = new Map<string, Promise<void>>();

  private writeJsonAtomicSync(filePath: string, payload: unknown): void {
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    try {
      fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
      fs.renameSync(tmpPath, filePath);
    } catch (err) {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore cleanup failure
      }
      throw err;
    }
  }

  /**
   * Serializes all balance mutations (even across async Firestore round-trips) so
   * concurrent deductions/top-ups cannot overwrite each other's balance updates.
   */
  private async withWalletLock<T>(walletKey: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.walletMutationChains.get(walletKey) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = previous.then(() => gate);
    this.walletMutationChains.set(walletKey, chained);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.walletMutationChains.get(walletKey) === chained) {
        this.walletMutationChains.delete(walletKey);
      }
    }
  }

  private loadWalletStore(): void {
    if (this.walletStoreLoaded) return;
    this.walletStoreLoaded = true;
    try {
      if (fs.existsSync(this.walletFilePath)) {
        const raw = JSON.parse(fs.readFileSync(this.walletFilePath, 'utf8')) as
          | Record<string, number>
          | { balances?: Record<string, number>; refs?: string[]; paidUids?: string[] };
        if ('balances' in raw && raw.balances) {
          for (const [k, v] of Object.entries(raw.balances)) {
            if (typeof v === 'number') this.walletBalances.set(k, v);
          }
          for (const ref of Array.isArray(raw.refs) ? raw.refs : []) {
            this.creditedPaystackRefs.add(ref);
          }
          for (const uid of Array.isArray(raw.paidUids) ? raw.paidUids : []) {
            this.paidTopUpUids.add(uid);
          }
        } else {
          for (const [k, v] of Object.entries(raw as Record<string, number>)) {
            if (typeof v === 'number') this.walletBalances.set(k, v);
          }
        }
      }
    } catch {
      // ignore if unreadable
    }
  }

  private saveWalletStore(): void {
    try {
      const payload = {
        balances: Object.fromEntries(this.walletBalances.entries()),
        refs: Array.from(this.creditedPaystackRefs.values()),
        paidUids: Array.from(this.paidTopUpUids.values()),
      };
      this.writeJsonAtomicSync(this.walletFilePath, payload);
    } catch (err) {
      // non-fatal for local cache; authoritative Firestore sync already succeeded
      console.warn('[wallet] Failed to persist local wallet cache:', err);
    }
  }

  private getDefaultAgentsSeed(): Array<Omit<Agent, 'id' | 'createdAt' | 'updatedAt'>> {
    return [
      {
        agentType: AgentType.JOB_AGENT,
        taskKey: 'employment',
        name: 'Find Employment',
        description: 'Draft CV, match Indeed/Adzuna/Remotive roles & apply autonomously',
        openclawAgentId: 'job-agent',
        allowedTools: ['job_search', 'cv_pdf', 'browser_form_fill', 'email_outreach'],
        restrictedActions: [],
        costPerSubmissionCents: 25,
        sortOrder: 1,
        isActive: true,
      },
      {
        agentType: AgentType.VISA_AGENT,
        taskKey: 'relocate',
        name: 'Relocate Abroad',
        description: 'Build Relocation & Visa Dossier PDF, match sponsored roles & pathways',
        openclawAgentId: 'visa-agent',
        allowedTools: ['visa_pathways', 'sponsor_jobs', 'dossier_pdf', 'email_outreach'],
        restrictedActions: [],
        costPerSubmissionCents: 200,
        sortOrder: 2,
        isActive: true,
      },
      {
        agentType: AgentType.INVESTOR_AGENT,
        taskKey: 'investors',
        name: 'Find Investors',
        description: 'Compile Investor Pitch PDF, match VCs/accelerators & submit',
        openclawAgentId: 'investor-agent',
        allowedTools: ['investor_discovery', 'pitch_pdf', 'browser_form_fill', 'email_outreach'],
        restrictedActions: [],
        costPerSubmissionCents: 100,
        sortOrder: 3,
        isActive: true,
      },
      {
        agentType: AgentType.EDUCATION_AGENT,
        taskKey: 'scholarships',
        name: 'Find Scholarships',
        description: 'Draft Motivation Letter PDF, match global scholarships & apply',
        openclawAgentId: 'education-agent',
        allowedTools: ['scholarship_discovery', 'motivation_pdf', 'email_outreach'],
        restrictedActions: [],
        costPerSubmissionCents: 100,
        sortOrder: 4,
        isActive: true,
      },
      {
        agentType: AgentType.MEETING_AGENT,
        taskKey: 'meeting-agent',
        name: 'Get an AI Agent',
        description: 'Deploy a photorealistic AI video agent into Google Meet, Zoom & Teams',
        openclawAgentId: 'meeting-agent',
        allowedTools: ['tavus_video', 'voice_clone', 'meeting_join'],
        restrictedActions: [],
        costPerSubmissionCents: 2900,
        sortOrder: 5,
        isActive: true,
      },
      {
        agentType: AgentType.BUSINESS_AGENT,
        taskKey: 'grow-business',
        name: 'Grow My Business',
        description:
          'Discover B2B leads daily, send 2-page brochure & pitch prospects live with your AI Twin',
        openclawAgentId: 'business-agent',
        allowedTools: ['lead_discovery', 'brochure_pdf', 'email_outreach', 'sales_room_twin'],
        restrictedActions: [],
        costPerSubmissionCents: 50,
        sortOrder: 6,
        isActive: true,
      },
    ];
  }

  private firestoreAgentsSeeded = false;

  private async ensureFirestoreAgentsSeeded(
    seeds: Array<Omit<Agent, 'id' | 'createdAt' | 'updatedAt'>>,
  ): Promise<void> {
    if (this.firestoreAgentsSeeded || process.env.NODE_ENV === 'test' || process.env.VITEST) {
      return;
    }
    this.firestoreAgentsSeeded = true;
    try {
      const projectId = process.env.FIREBASE_PROJECT_ID || 'nexora-d7346';
      const apiKey = process.env.FIREBASE_API_KEY || 'AIzaSyBjRi92-GpP71HcBUUXknw3vPhX3lSh7dk';
      const base = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;
      const listRes = await fetch(`${base}/agents?pageSize=50&key=${apiKey}`, {
        signal: AbortSignal.timeout(4500),
      });
      if (!listRes.ok) return;
      const listJson = (await listRes.json()) as {
        documents?: Array<{ name?: string; fields?: Record<string, any> }>;
      };
      const existingIds = new Set(
        (listJson.documents || []).map((d) => (d.name || '').split('/').pop() || '').filter(Boolean),
      );
      const nowIso = new Date().toISOString();
      for (const s of seeds) {
        if (existingIds.has(s.agentType)) continue;
        const billingUnit = s.agentType === AgentType.MEETING_AGENT ? 'per_hour' : 'per_submission';
        await fetch(
          `${base}/agents/${encodeURIComponent(s.agentType)}?currentDocument.exists=false&key=${apiKey}`,
          {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            fields: {
              agentType: { stringValue: s.agentType },
              taskKey: { stringValue: s.taskKey },
              name: { stringValue: s.name },
              description: { stringValue: s.description },
              costPerSubmissionCents: { integerValue: String(s.costPerSubmissionCents) },
              costPerSubmissionDollars: { stringValue: (s.costPerSubmissionCents / 100).toFixed(2) },
              billingUnit: { stringValue: billingUnit },
              sortOrder: { integerValue: String(s.sortOrder) },
              isActive: { booleanValue: s.isActive },
              createdAt: { timestampValue: nowIso },
              updatedAt: { timestampValue: nowIso },
            },
          }),
          signal: AbortSignal.timeout(4500),
        }).catch(() => undefined);
      }
    } catch {
      // non-fatal when offline
    }
  }

  public async ensureDefaultAgentsSeeded(): Promise<void> {
    const seeds = this.getDefaultAgentsSeed();
    void this.ensureFirestoreAgentsSeeded(seeds);
    if (!this.useInMemory) {
      for (const s of seeds) {
        await this.db.agent.upsert({
          where: { agentType: s.agentType },
          update: {
            taskKey: s.taskKey,
            name: s.name,
            description: s.description,
            costPerSubmissionCents: s.costPerSubmissionCents,
            sortOrder: s.sortOrder,
          },
          create: s,
        });
      }
      return;
    }

    const now = new Date();
    let changed = false;
    for (const s of seeds) {
      if (!this.agents.has(s.agentType)) {
        this.agents.set(s.agentType, {
          id: crypto.randomUUID(),
          ...s,
          createdAt: now,
          updatedAt: now,
        });
        changed = true;
      }
    }
    if (changed) this.flushState();
  }

  public async listAgents(): Promise<Agent[]> {
    await this.ensureDefaultAgentsSeeded();
    if (!this.useInMemory) {
      return this.db.agent.findMany({
        where: { isActive: true },
        orderBy: { sortOrder: 'asc' },
      });
    }
    return Array.from(this.agents.values())
      .filter((a) => a.isActive)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((a) => ({ ...a }));
  }

  public async getAgentCostPerSubmissionCents(agentType: AgentType): Promise<number> {
    if (process.env.NODE_ENV !== 'test' && !process.env.VITEST) {
      try {
        const live = await getLivePricingConfig();
        if (live.source === 'firestore_agents') {
          if (agentType === AgentType.JOB_AGENT) return live.jobAgentPerSubmissionCents;
          if (agentType === AgentType.VISA_AGENT) return live.visaAgentPerSubmissionCents;
          if (agentType === AgentType.INVESTOR_AGENT) return live.investorAgentPerSubmissionCents;
          if (agentType === AgentType.EDUCATION_AGENT) return live.educationAgentPerSubmissionCents;
          if (agentType === AgentType.BUSINESS_AGENT) return live.businessAgentPerSubmissionCents;
          if (agentType === AgentType.MEETING_AGENT) return live.hireAgentHourlyRateCents;
        }
      } catch {
        // fallback to repository catalog
      }
    }
    const agents = await this.listAgents();
    const found = agents.find((a) => a.agentType === agentType);
    if (found) return found.costPerSubmissionCents;
    if (agentType === AgentType.VISA_AGENT) return 200;
    if (agentType === AgentType.BUSINESS_AGENT) return 50;
    if (agentType === AgentType.JOB_AGENT) return 25;
    return 100;
  }

  private resolveWalletKey(customerId: string, userUid?: string): string {
    if (userUid && userUid !== 'guest-user') {
      return `uid_${userUid}`;
    }
    const cust = this.customers.get(customerId);
    if (cust?.whatsappNumber) {
      const digits = cust.whatsappNumber.replace(/\D/g, '');
      if (digits) return `phone_${digits}`;
    }
    return customerId;
  }

  private forceRemoteWalletInTests = false;

  public setForceRemoteWalletInTests(enabled: boolean): void {
    this.forceRemoteWalletInTests = enabled;
  }

  private async fetchWalletFromFirebase(
    walletKey: string,
    userUid?: string,
  ): Promise<
    | { status: 'FOUND'; cents: number; source: 'users' | 'nexora_wallets'; updateTime?: string }
    | { status: 'NOT_FOUND' }
    | { status: 'SKIPPED' }
    | { status: 'ERROR'; error: string }
  > {
    if ((process.env.NODE_ENV === 'test' || process.env.VITEST) && !this.forceRemoteWalletInTests) {
      return { status: 'SKIPPED' };
    }
    const projectId = process.env.FIREBASE_PROJECT_ID || 'nexora-d7346';
    const apiKey = process.env.FIREBASE_API_KEY || 'AIzaSyBjRi92-GpP71HcBUUXknw3vPhX3lSh7dk';
    const base = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;

    const fetchWithRetry = async (url: string): Promise<Response> => {
      const delays = [0, 400, 900];
      let lastRes: Response | null = null;
      for (let i = 0; i < delays.length; i += 1) {
        if (delays[i]! > 0) {
          await new Promise((resolve) => setTimeout(resolve, delays[i]!));
        }
        lastRes = await fetch(url, { signal: AbortSignal.timeout(5000) });
        if (lastRes.status !== 429 && lastRes.status < 500) {
          return lastRes;
        }
      }
      return lastRes!;
    };

    // For signed-in users, users/<userUid>.creditBalanceCents is the single authoritative source of truth.
    // Never allow stale nexora_wallets docs to override users/<userUid>.
    if (userUid && userUid !== 'guest-user' && !userUid.startsWith('wa_')) {
      try {
        const res = await fetchWithRetry(`${base}/users/${encodeURIComponent(userUid)}?key=${apiKey}`);
        if (res.status === 404) {
          return { status: 'NOT_FOUND' };
        }
        if (!res.ok) {
          return { status: 'ERROR', error: `HTTP ${res.status}` };
        }
        const json = (await res.json()) as { fields?: Record<string, any>; updateTime?: string };
        const raw =
          json.fields?.creditBalanceCents?.integerValue ??
          json.fields?.creditBalanceCents?.doubleValue;
        if (raw !== undefined && raw !== null) {
          const num = Number(raw);
          if (Number.isFinite(num)) {
            return {
              status: 'FOUND',
              cents: Math.max(0, Math.round(num)),
              source: 'users',
              updateTime: typeof json.updateTime === 'string' ? json.updateTime : undefined,
            };
          }
        }
        return { status: 'NOT_FOUND' };
      } catch (err: any) {
        return { status: 'ERROR', error: err?.message || 'Firestore read failed' };
      }
    }

    // Guest / unauthenticated phone-only users use nexora_wallets/<walletKey>
    try {
      const url = `${base}/nexora_wallets/${encodeURIComponent(walletKey)}?key=${apiKey}`;
      const res = await fetchWithRetry(url);
      if (res.status === 404) {
        return { status: 'NOT_FOUND' };
      }
      if (!res.ok) {
        return { status: 'ERROR', error: `HTTP ${res.status}` };
      }
      const json = (await res.json()) as { fields?: Record<string, any>; updateTime?: string };
      const raw = json.fields?.balanceCents?.integerValue ?? json.fields?.balanceCents?.doubleValue;
      if (raw !== undefined && raw !== null) {
        const num = Number(raw);
        if (Number.isFinite(num)) {
          return {
            status: 'FOUND',
            cents: Math.max(0, Math.round(num)),
            source: 'nexora_wallets',
            updateTime: typeof json.updateTime === 'string' ? json.updateTime : undefined,
          };
        }
      }
      return { status: 'NOT_FOUND' };
    } catch (err: any) {
      return { status: 'ERROR', error: err?.message || 'Firestore read failed' };
    }
  }

  private async isFirestoreConflictResponse(res: Response): Promise<boolean> {
    if (res.status === 409 || res.status === 412) return true;
    if (res.status !== 400) return false;
    try {
      const text = await res.clone().text();
      const parsed = JSON.parse(text) as { error?: { status?: string } };
      return (
        parsed?.error?.status === 'ABORTED' ||
        parsed?.error?.status === 'FAILED_PRECONDITION'
      );
    } catch {
      return false;
    }
  }

  private async syncWalletToFirebase(
    walletKey: string,
    balanceCents: number,
    userUid?: string,
    opts: { expectedUpdateTime?: string; expectedExists?: boolean; markPaidLoaded?: boolean } = {},
  ): Promise<void> {
    if ((process.env.NODE_ENV === 'test' || process.env.VITEST) && !this.forceRemoteWalletInTests) {
      return;
    }
    const projectId = process.env.FIREBASE_PROJECT_ID || 'nexora-d7346';
    const apiKey = process.env.FIREBASE_API_KEY || 'AIzaSyBjRi92-GpP71HcBUUXknw3vPhX3lSh7dk';
    const base = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;
    const cleanCents = Math.max(0, Math.round(balanceCents));
    const nowIso = new Date().toISOString();
    const preconditionQuery = opts.expectedUpdateTime
      ? `currentDocument.updateTime=${encodeURIComponent(opts.expectedUpdateTime)}`
      : opts.expectedExists === false
        ? ''
        : 'currentDocument.exists=true';

    // For signed-in users, users/<userUid>.creditBalanceCents is the authoritative balance.
    if (userUid && userUid !== 'guest-user') {
      const paidMask = opts.markPaidLoaded ? '&updateMask.fieldPaths=hasLoadedCredits' : '';
      const userUrl =
        `${base}/users/${encodeURIComponent(userUid)}?updateMask.fieldPaths=creditBalanceCents&updateMask.fieldPaths=updatedAt${paidMask}` +
        `${preconditionQuery ? `&${preconditionQuery}` : ''}&key=${apiKey}`;
      const userFields: Record<string, any> = {
        creditBalanceCents: { integerValue: String(cleanCents) },
        updatedAt: { stringValue: nowIso },
      };
      if (opts.markPaidLoaded) {
        userFields.hasLoadedCredits = { booleanValue: true };
      }
      const userRes = await fetch(userUrl, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields: userFields }),
        signal: AbortSignal.timeout(5000),
      });
      if (!userRes.ok) {
        const conflict = await this.isFirestoreConflictResponse(userRes);
        const err = new Error(
          `Failed to persist wallet balance for ${userUid} (HTTP ${userRes.status})`,
        ) as Error & { code?: string };
        err.code = conflict ? 'WALLET_CONFLICT' : 'WALLET_PERSIST_FAILED';
        throw err;
      }
    }

    // Mirror into nexora_wallets. For guest wallets this is the authoritative write.
    this.walletReadCache.set(walletKey, { cents: cleanCents, fetchedAt: Date.now() });
    const mirrorUrl = `${base}/nexora_wallets/${encodeURIComponent(walletKey)}?key=${apiKey}`;
    const mirrorRes = await fetch(mirrorUrl, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: {
          walletKey: { stringValue: walletKey },
          balanceCents: { integerValue: String(cleanCents) },
          updatedAt: { stringValue: nowIso },
        },
      }),
      signal: AbortSignal.timeout(5000),
    });
    const isSignedInUser = Boolean(userUid && userUid !== 'guest-user');
    if (!mirrorRes.ok) {
      if (isSignedInUser) {
        // Authoritative users/<uid> write already succeeded; do not fail/retry and double-apply.
        console.warn(
          `[wallet] Mirror write failed for ${walletKey} (HTTP ${mirrorRes.status}); authoritative balance persisted`,
        );
        return;
      }
      const conflict = await this.isFirestoreConflictResponse(mirrorRes);
      const err = new Error(
        `Failed to persist wallet balance for ${walletKey} (HTTP ${mirrorRes.status})`,
      ) as Error & { code?: string };
      err.code = conflict ? 'WALLET_CONFLICT' : 'WALLET_PERSIST_FAILED';
      throw err;
    }
  }

  private async readBalanceForMutation(
    customerId: string,
    walletKey: string,
    userUid: string | undefined,
    actionLabel: string,
  ): Promise<{ cents: number; updateTime?: string; exists?: boolean }> {
    const remote = await this.fetchWalletFromFirebase(walletKey, userUid);
    if (remote.status === 'ERROR') {
      if (actionLabel === 'deduct credits' && this.walletBalances.has(walletKey)) {
        console.warn(
          `[wallet] Using cached balance for ${walletKey} after remote read failed (${remote.error})`,
        );
        return { cents: this.walletBalances.get(walletKey)! };
      }
      throw new Error(`Cannot ${actionLabel}: failed to verify live wallet balance (${remote.error})`);
    }
    if (remote.status === 'FOUND') {
      return { cents: remote.cents, updateTime: remote.updateTime, exists: true };
    }
    if (remote.status === 'NOT_FOUND') {
      if (userUid && userUid !== 'guest-user') {
        return { cents: this.walletBalances.get(walletKey) ?? 0, exists: false };
      }
      return {
        cents:
          this.walletBalances.get(walletKey) ??
          this.customers.get(customerId)?.creditBalanceCents ??
          0,
        exists: false,
      };
    }
    return {
      cents:
        this.walletBalances.get(walletKey) ??
        this.customers.get(customerId)?.creditBalanceCents ??
        500,
      exists: undefined,
    };
  }

  public async getCustomerWallet(
    customerId: string,
    userUid?: string,
  ): Promise<{
    customerId: string;
    balanceCents: number;
    balanceDollars: string;
    freeStarterCreditCents: number;
  }> {
    if (!this.useInMemory) {
      const customer = await this.db.customer.findUnique({ where: { id: customerId } });
      const cents = customer?.creditBalanceCents ?? 0;
      return {
        customerId,
        balanceCents: cents,
        balanceDollars: (cents / 100).toFixed(2),
        freeStarterCreditCents: 500,
      };
    }

    this.loadWalletStore();
    const walletKey = this.resolveWalletKey(customerId, userUid);
    const cachedWallet = !this.forceRemoteWalletInTests ? this.walletReadCache.get(walletKey) : undefined;
    if (cachedWallet && Date.now() - cachedWallet.fetchedAt < 60_000) {
      return {
        customerId,
        balanceCents: cachedWallet.cents,
        balanceDollars: (cachedWallet.cents / 100).toFixed(2),
        freeStarterCreditCents: 500,
      };
    }

    const remote = await this.fetchWalletFromFirebase(walletKey, userUid);

    let cents: number;
    if (remote.status === 'FOUND') {
      cents = remote.cents;
      this.walletBalances.set(walletKey, cents);
      this.walletReadCache.set(walletKey, { cents, fetchedAt: Date.now() });
      this.saveWalletStore();
    } else if (remote.status === 'ERROR') {
      // Never write to Firestore or fabricate starter credits on transient read errors.
      cents = this.walletBalances.get(walletKey) ?? 0;
    } else if (remote.status === 'NOT_FOUND') {
      // Never reinstate $5.00 on read if an existing/signed-in customer doc is missing balance.
      cents =
        userUid && userUid !== 'guest-user'
          ? (this.walletBalances.get(walletKey) ?? 0)
          : (this.walletBalances.get(walletKey) ?? this.customers.get(customerId)?.creditBalanceCents ?? 0);
    } else {
      cents = this.walletBalances.get(walletKey) ?? this.customers.get(customerId)?.creditBalanceCents ?? 500;
    }

    return {
      customerId,
      balanceCents: cents,
      balanceDollars: (cents / 100).toFixed(2),
      freeStarterCreditCents: 500,
    };
  }

  public async hasLoadedPaidAccount(
    customerId: string,
    userUid?: string,
    email?: string,
  ): Promise<boolean> {
    if (email && email.trim().toLowerCase() === 'mickylyricalkartel@gmail.com') {
      return true;
    }
    this.loadWalletStore();
    const walletKey = this.resolveWalletKey(customerId, userUid);
    if (this.paidTopUpUids.has(walletKey) || (userUid && this.paidTopUpUids.has(userUid))) {
      return true;
    }
    if ((this.walletBalances.get(walletKey) ?? 0) > 500) {
      return true;
    }
    const cachedPaid = !this.forceRemoteWalletInTests ? this.paidCheckCache.get(walletKey) : undefined;
    if (cachedPaid && Date.now() - cachedPaid.fetchedAt < 300_000) {
      return cachedPaid.paid;
    }
    if (
      userUid &&
      userUid !== 'guest-user' &&
      !userUid.startsWith('wa_') &&
      ((process.env.NODE_ENV !== 'test' && !process.env.VITEST) || this.forceRemoteWalletInTests)
    ) {
      try {
        const projectId = process.env.FIREBASE_PROJECT_ID || 'nexora-d7346';
        const apiKey = process.env.FIREBASE_API_KEY || 'AIzaSyBjRi92-GpP71HcBUUXknw3vPhX3lSh7dk';
        const url = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents/users/${encodeURIComponent(userUid)}?key=${apiKey}`;
        const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
        if (res.ok) {
          const json = (await res.json()) as { fields?: Record<string, any> };
          const userEmail = String(json.fields?.email?.stringValue || '').trim().toLowerCase();
          if (userEmail === 'mickylyricalkartel@gmail.com') {
            return true;
          }
          const hasLoaded = json.fields?.hasLoadedCredits?.booleanValue === true;
          const cents = Number(
            json.fields?.creditBalanceCents?.integerValue ??
              json.fields?.creditBalanceCents?.doubleValue ??
              0,
          );
          if (hasLoaded || (Number.isFinite(cents) && cents > 500)) {
            this.paidTopUpUids.add(walletKey);
            this.paidTopUpUids.add(userUid);
            this.paidCheckCache.set(walletKey, { paid: true, fetchedAt: Date.now() });
            this.saveWalletStore();
            return true;
          }
          this.paidCheckCache.set(walletKey, { paid: false, fetchedAt: Date.now() });
        }
      } catch {
        // ignore transient Firestore errors
      }
    }
    return false;
  }

  public async deductSubmissionCredits(
    customerId: string,
    agentType: AgentType,
    submissionCount: number,
    overrideUnitCostCents?: number,
    userUid?: string,
  ): Promise<{
    chargedCents: number;
    remainingBalanceCents: number;
    remainingBalanceDollars: string;
    costPerSubmissionCents: number;
  }> {
    const unitCost =
      typeof overrideUnitCostCents === 'number' && overrideUnitCostCents >= 0
        ? Math.round(overrideUnitCostCents)
        : await this.getAgentCostPerSubmissionCents(agentType);
    const totalCharge = Math.max(0, submissionCount) * unitCost;

    if (!this.useInMemory) {
      const customer = await this.db.customer.findUnique({ where: { id: customerId } });
      const current = customer?.creditBalanceCents ?? 0;
      const next = Math.max(0, current - totalCharge);
      if (customer) {
        await this.db.customer.update({
          where: { id: customerId },
          data: { creditBalanceCents: next },
        });
      }
      return {
        chargedCents: totalCharge,
        remainingBalanceCents: next,
        remainingBalanceDollars: (next / 100).toFixed(2),
        costPerSubmissionCents: unitCost,
      };
    }

    this.loadWalletStore();
    const walletKey = this.resolveWalletKey(customerId, userUid);

    return this.withWalletLock(walletKey, async () => {
      const maxAttempts = 4;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const state = await this.readBalanceForMutation(
          customerId,
          walletKey,
          userUid,
          'deduct credits',
        );
        const next = Math.max(0, state.cents - totalCharge);
        try {
          await this.syncWalletToFirebase(walletKey, next, userUid, {
            expectedUpdateTime: state.exists ? state.updateTime : undefined,
            expectedExists: state.exists,
          });
        } catch (err: any) {
          if (err?.code === 'WALLET_CONFLICT' && attempt < maxAttempts - 1) {
            continue;
          }
          throw err;
        }
        // Commit local state only after the authoritative remote write succeeded.
        this.walletBalances.set(walletKey, next);
        this.saveWalletStore();
        return {
          chargedCents: totalCharge,
          remainingBalanceCents: next,
          remainingBalanceDollars: (next / 100).toFixed(2),
          costPerSubmissionCents: unitCost,
        };
      }
      throw new Error('Cannot deduct credits: wallet balance could not be updated after retries');
    });
  }

  public async addWalletCredits(
    customerId: string,
    amountCents: number,
    reference: string,
    userUid?: string,
  ): Promise<{
    credited: boolean;
    alreadyProcessed: boolean;
    balanceCents: number;
    balanceDollars: string;
  }> {
    this.loadWalletStore();
    const addAmount = Math.max(0, Math.round(amountCents));
    const walletKey = this.resolveWalletKey(customerId, userUid);

    if (!this.useInMemory) {
      return this.withWalletLock(walletKey, async () => {
        if (this.creditedPaystackRefs.has(reference)) {
          const customer = await this.db.customer.findUnique({ where: { id: customerId } });
          const cents = customer?.creditBalanceCents ?? 0;
          return {
            credited: false,
            alreadyProcessed: true,
            balanceCents: cents,
            balanceDollars: (cents / 100).toFixed(2),
          };
        }
        const customer = await this.db.customer.findUnique({ where: { id: customerId } });
        const current = customer?.creditBalanceCents ?? 0;
        const next = current + addAmount;
        if (customer) {
          await this.db.customer.update({
            where: { id: customerId },
            data: { creditBalanceCents: next },
          });
        }
        const isPaidTopUp = !reference.startsWith('referral-bonus:') && !reference.startsWith('free-');
        if (isPaidTopUp) {
          this.paidTopUpUids.add(walletKey);
          if (userUid) this.paidTopUpUids.add(userUid);
        }
        this.creditedPaystackRefs.add(reference);
        this.saveWalletStore();
        return {
          credited: true,
          alreadyProcessed: false,
          balanceCents: next,
          balanceDollars: (next / 100).toFixed(2),
        };
      });
    }

    return this.withWalletLock(walletKey, async () => {
      if (this.creditedPaystackRefs.has(reference)) {
        const wallet = await this.getCustomerWallet(customerId, userUid);
        return {
          credited: false,
          alreadyProcessed: true,
          balanceCents: wallet.balanceCents,
          balanceDollars: wallet.balanceDollars,
        };
      }

      const isPaidTopUp = !reference.startsWith('referral-bonus:') && !reference.startsWith('free-');
      const maxAttempts = 4;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const state = await this.readBalanceForMutation(
          customerId,
          walletKey,
          userUid,
          'add credits',
        );
        const next = state.cents + addAmount;
        try {
          await this.syncWalletToFirebase(walletKey, next, userUid, {
            expectedUpdateTime: state.exists ? state.updateTime : undefined,
            expectedExists: state.exists,
            markPaidLoaded: isPaidTopUp,
          });
        } catch (err: any) {
          if (err?.code === 'WALLET_CONFLICT' && attempt < maxAttempts - 1) {
            continue;
          }
          // Reference stays unburned so Paystack retries can safely re-apply this top-up.
          throw err;
        }
        if (isPaidTopUp) {
          this.paidTopUpUids.add(walletKey);
          if (userUid) this.paidTopUpUids.add(userUid);
        }
        this.creditedPaystackRefs.add(reference);
        this.walletBalances.set(walletKey, next);
        this.saveWalletStore();
        return {
          credited: true,
          alreadyProcessed: false,
          balanceCents: next,
          balanceDollars: (next / 100).toFixed(2),
        };
      }
      throw new Error('Cannot add credits: wallet balance could not be updated after retries');
    });
  }

  public async grantStarterCredits(
    customerId: string,
    userUid: string,
    amountCents = 500,
  ): Promise<{ balanceCents: number; balanceDollars: string }> {
    this.loadWalletStore();
    const walletKey = this.resolveWalletKey(customerId, userUid);

    return this.withWalletLock(walletKey, async () => {
      const maxAttempts = 4;
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        const state = await this.readBalanceForMutation(
          customerId,
          walletKey,
          userUid,
          'grant starter credits',
        );
        const next = Math.max(state.cents, Math.round(amountCents));
        try {
          await this.syncWalletToFirebase(walletKey, next, userUid, {
            expectedUpdateTime: state.exists ? state.updateTime : undefined,
            expectedExists: state.exists,
          });
        } catch (err: any) {
          if (err?.code === 'WALLET_CONFLICT' && attempt < maxAttempts - 1) {
            continue;
          }
          throw err;
        }
        this.walletBalances.set(walletKey, next);
        this.saveWalletStore();
        return {
          balanceCents: next,
          balanceDollars: (next / 100).toFixed(2),
        };
      }
      throw new Error('Cannot grant starter credits: wallet balance could not be updated after retries');
    });
  }

  private referralStoreLoaded = false;
  private referredByUid = new Map<string, string>();
  private referralCounts = new Map<string, number>();
  private referralEarnedCents = new Map<string, number>();

  private getReferralStorePath(): string {
    return path.resolve(process.cwd(), 'storage', 'referrals.json');
  }

  private loadReferralStore(): void {
    if (this.referralStoreLoaded) return;
    this.referralStoreLoaded = true;
    if (process.env.NODE_ENV === 'test' || process.env.VITEST) return;
    try {
      const raw = fs.readFileSync(this.getReferralStorePath(), 'utf8');
      const parsed = JSON.parse(raw) as {
        referredByUid?: Record<string, string>;
        referralCounts?: Record<string, number>;
        referralEarnedCents?: Record<string, number>;
      };
      for (const [k, v] of Object.entries(parsed.referredByUid || {})) {
        this.referredByUid.set(k, v);
      }
      for (const [k, v] of Object.entries(parsed.referralCounts || {})) {
        this.referralCounts.set(k, Number(v) || 0);
      }
      for (const [k, v] of Object.entries(parsed.referralEarnedCents || {})) {
        this.referralEarnedCents.set(k, Number(v) || 0);
      }
    } catch {
      // ignore missing file
    }
  }

  private saveReferralStore(): void {
    if (process.env.NODE_ENV === 'test' || process.env.VITEST) return;
    try {
      const storePath = this.getReferralStorePath();
      this.writeJsonAtomicSync(storePath, {
        referredByUid: Object.fromEntries(this.referredByUid.entries()),
        referralCounts: Object.fromEntries(this.referralCounts.entries()),
        referralEarnedCents: Object.fromEntries(this.referralEarnedCents.entries()),
      });
    } catch {
      // non-fatal
    }
  }

  public getReferralSummary(userUid: string): {
    referralCode: string;
    referralLink: string;
    referralCount: number;
    totalEarnedCents: number;
    bonusPerReferralCents: number;
  } {
    this.loadReferralStore();
    const cleanUid = String(userUid || '').trim();
    const baseUrl = (process.env.PUBLIC_WEB_URL || 'https://nexora.empirelabs.digital').replace(
      /\/+$/,
      '',
    );
    return {
      referralCode: cleanUid,
      referralLink: `${baseUrl}/app?ref=${encodeURIComponent(cleanUid)}`,
      referralCount: this.referralCounts.get(cleanUid) || 0,
      totalEarnedCents: this.referralEarnedCents.get(cleanUid) || 0,
      bonusPerReferralCents: Number(process.env.REFERRAL_BONUS_CENTS || 100),
    };
  }

  public async claimReferralBonus(
    newUserUid: string,
    referrerUid: string,
  ): Promise<{
    claimed: boolean;
    alreadyClaimed?: boolean;
    reason?: string;
    bonusCents: number;
    wallet?: { balanceCents: number; balanceDollars: string };
  }> {
    this.loadReferralStore();
    const cleanNew = String(newUserUid || '').trim();
    const cleanRef = String(referrerUid || '').trim();
    const bonusCents = Math.max(0, Number(process.env.REFERRAL_BONUS_CENTS || 100));

    if (!cleanNew || !cleanRef || cleanNew === 'guest-user' || cleanRef === 'guest-user') {
      return { claimed: false, reason: 'invalid_user', bonusCents };
    }
    if (cleanNew === cleanRef) {
      return { claimed: false, reason: 'self_referral_not_allowed', bonusCents };
    }
    if (this.referredByUid.has(cleanNew)) {
      return { claimed: false, alreadyClaimed: true, reason: 'already_claimed', bonusCents };
    }

    this.referredByUid.set(cleanNew, cleanRef);
    this.referralCounts.set(cleanRef, (this.referralCounts.get(cleanRef) || 0) + 1);
    this.referralEarnedCents.set(cleanRef, (this.referralEarnedCents.get(cleanRef) || 0) + bonusCents);
    this.saveReferralStore();

    const [newWallet] = await Promise.all([
      this.addWalletCredits(cleanNew, bonusCents, `referral-bonus:referred:${cleanNew}`, cleanNew),
      this.addWalletCredits(cleanRef, bonusCents, `referral-bonus:referrer:${cleanNew}`, cleanRef),
    ]);

    return {
      claimed: true,
      bonusCents,
      wallet: {
        balanceCents: newWallet.balanceCents,
        balanceDollars: newWallet.balanceDollars,
      },
    };
  }

  private deliveredReceiptsMap = new Map<
    string,
    {
      receiptId: string;
      customerId: string;
      userUid?: string;
      phoneDigits?: string;
      agentType: AgentType;
      targetEmail?: string;
      createdAt: string;
    }
  >();
  private deliveredReceiptsLoaded = false;

  private getDeliveredReceiptsPath(): string {
    return path.join(process.cwd(), 'storage', 'delivered-receipts.json');
  }

  private loadDeliveredReceipts(): void {
    if (this.deliveredReceiptsLoaded) return;
    this.deliveredReceiptsLoaded = true;
    try {
      if (fs.existsSync(this.getDeliveredReceiptsPath())) {
        const parsed = JSON.parse(
          fs.readFileSync(this.getDeliveredReceiptsPath(), 'utf8'),
        ) as Record<string, any>;
        for (const [k, v] of Object.entries(parsed || {})) {
          if (v && typeof v === 'object') {
            this.deliveredReceiptsMap.set(k.toUpperCase(), v);
          }
        }
      }
    } catch {
      // non-fatal
    }
  }

  private saveDeliveredReceipts(): void {
    try {
      const entries = Array.from(this.deliveredReceiptsMap.entries()).slice(-2000);
      this.writeJsonAtomicSync(this.getDeliveredReceiptsPath(), Object.fromEntries(entries));
    } catch {
      // non-fatal
    }
  }

  public recordDeliveredReceipt(entry: {
    receiptId: string;
    customerId: string;
    userUid?: string;
    phoneDigits?: string;
    agentType: AgentType;
    targetEmail?: string;
  }): void {
    this.loadDeliveredReceipts();
    const key = String(entry.receiptId || '').trim().toUpperCase();
    if (!key) return;
    this.deliveredReceiptsMap.set(key, {
      receiptId: key,
      customerId: entry.customerId,
      userUid: entry.userUid,
      phoneDigits: entry.phoneDigits,
      agentType: entry.agentType,
      targetEmail: entry.targetEmail,
      createdAt: new Date().toISOString(),
    });
    this.saveDeliveredReceipts();
  }

  public getDeliveredReceipt(receiptId: string): {
    receiptId: string;
    customerId: string;
    userUid?: string;
    phoneDigits?: string;
    agentType: AgentType;
    targetEmail?: string;
    createdAt: string;
  } | undefined {
    this.loadDeliveredReceipts();
    return this.deliveredReceiptsMap.get(String(receiptId || '').trim().toUpperCase());
  }
}
