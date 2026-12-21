export type ActorId = 'A' | 'B';

/** Request identity is distinct from the actor, so retries can reuse it. */
export interface RequestIdentity {
  readonly actorId: ActorId;
  readonly requestId: string;
}

export type RequestPair = readonly [RequestIdentity, RequestIdentity];
export type ReservationPolicy =
  | 'stale-write'
  | 'refresh-display'
  | 'conditional-ignore-result'
  | 'conditional-confirm-success';

export interface Scenario {
  readonly id: string;
  readonly resource: 'seat' | 'library-copy' | 'limited-unit';
  readonly capacity: number;
  readonly requests: RequestPair;
}

export interface LessonEvent {
  readonly request: RequestIdentity;
  readonly operation: 'read' | 'write';
}

/** Array order is execution order; no clock or random scheduling is involved. */
export type Schedule = readonly LessonEvent[];

export interface SuccessfulConfirmation {
  readonly request: RequestIdentity;
  readonly eventIndex: number;
}

export interface LessonState {
  readonly remaining: number;
  readonly cachedReads: Readonly<Record<ActorId, number | null>>;
  readonly confirmations: readonly SuccessfulConfirmation[];
}

export interface EventTransition {
  readonly eventIndex: number;
  readonly event: LessonEvent;
  readonly before: LessonState;
  readonly after: LessonState;
  readonly readValue: number | null;
  readonly outcome: 'read' | 'confirmed' | 'rejected';
  readonly warning: CapacityWarning | null;
  readonly writeResult: { readonly returnedRows: 0 | 1; readonly committed: boolean } | null;
}

export interface RepairChoice {
  readonly policy: ReservationPolicy;
  readonly label: string;
  readonly explanation: string;
}

export interface CapacityWarning {
  readonly code: 'capacity-mismatch';
  readonly capacity: number;
  readonly accountedInventory: number;
  readonly message: string;
}

export interface LessonReplay {
  /** Number of executed events, from zero through schedule length. */
  readonly cursor: number;
  readonly state: LessonState;
  readonly transitions: readonly EventTransition[];
  readonly warning: CapacityWarning | null;
}

export type RubricItemId =
  | 'capacity-rule'
  | 'interleaving'
  | 'atomic-condition'
  | 'confirmation-on-success';

export interface RubricItem {
  readonly id: RubricItemId;
  readonly criterion: string;
  readonly example: string;
  readonly nearMiss: string;
}

/** Null means unscored; zero means reviewed and not yet demonstrated. */
export type RubricReview = Readonly<Record<RubricItemId, 0 | 1 | null>>;

export interface Prediction {
  readonly remaining: number;
  readonly confirmationCount: number;
}

/** Browser-owned data only. No interview payload, persistence or service linkage. */
export interface LessonAttempt {
  readonly id: string;
  readonly scenario: Scenario;
  readonly policy: ReservationPolicy;
  readonly schedule: Schedule;
  readonly cursor: number;
  readonly initialState: LessonState;
  readonly transitions: readonly EventTransition[];
  readonly prediction: Prediction | null;
  readonly priorExplanation: string | null;
  readonly revisedExplanation: string | null;
  readonly review: RubricReview;
}
