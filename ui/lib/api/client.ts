/**
 * HTTP API Client for architxt Backend — barrel.
 *
 * 100% decoupled - only HTTP calls to Express backend.
 * Implementation split into ./core plus per-domain modules; this file preserves
 * the original single-module import surface.
 */

export { ApiError } from './core';
export * from './bank-settings';
export * from './config';
export * from './contexts';
export * from './contextual-graph';
export * from './directives';
export * from './documents';
export * from './edge-types';
export * from './entities';
export * from './entity-info';
export * from './entity-types';
export * from './health';
export * from './hindsight';
export * from './mental-models';
export * from './metadata';
export * from './monitoring';
export * from './research';
export * from './servers';
export * from './tags';
export * from './trace-profiles';
export * from './views';

export type { Document, DocumentProcessingOptions, Context, Directive, Tag, TaxonomyNode, Server, ContextualGraphBankConfig, Metadata, Entity, EntityType, EntityTypeRelation, EntityRelation, EdgeType, MentalModel, DerivedMentalModel, MentalModelEntityOverrides, MentalModelEdgeEntityPair, MentalModelReturns, BankSettings, View, ViewGroup, CreateViewGroupRequest, UpdateViewGroupRequest, CreateViewRequest, UpdateViewRequest, ViewTimelineSlice, C4Element, ArchiMateElement, LikeC4Shape, TraceProfile, TraceProfileVersion, TraceEngineManifest, TraceProfileValidationResult, TraceProfileSuggestionResult, TraceProfileFieldExtractionResult, TraceProfileDiscoveryHistogramResult, TraceProfileSequencePreviewResult, EntityHistogramResult } from '../types';
