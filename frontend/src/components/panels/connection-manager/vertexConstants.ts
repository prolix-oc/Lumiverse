export const VERTEX_REGIONS = [
  'us-central1', 'us-east1', 'us-east4', 'us-west1', 'us-west4',
  'europe-west1', 'europe-west2', 'europe-west3', 'europe-west4',
  'asia-south1', 'asia-southeast1', 'asia-east1', 'asia-northeast1',
  'northamerica-northeast1', 'australia-southeast1', 'global',
]

/**
 * Region a new Vertex connection starts with. Google serves the current Gemini
 * text and speech models from `global`, and most are not in single regions such
 * as `us-central1`. The backend also reads a missing region as `global`.
 */
export const DEFAULT_VERTEX_REGION = 'global'
