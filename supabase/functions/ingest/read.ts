import { z } from 'zod'
import type { SupabaseClient } from './client.ts'
import { ForbiddenError } from './errors.ts'

function canReadPlant(token: Solaroid.Supabase.Access.Token, plantId: string) {
  return plantId === token.plant_id || Object.hasOwn(token.reads, plantId)
}

function canReadLocation(token: Solaroid.Supabase.Access.Token, plantId: string) {
  return (token.kind === 'ingest' && plantId === token.plant_id) || token.reads[plantId]?.includes('loc') === true
}

/** Portal users get documents and payments of every assigned plant. Extra plants of a raw token are for energy comparison only. */
function isAssignedPlant(token: Solaroid.Supabase.Access.Token, plantId: string) {
  return token.kind === 'auth' ? canReadPlant(token, plantId) : plantId === token.plant_id
}

async function read(request: Request, token: Solaroid.Supabase.Access.Token, client: SupabaseClient) {
  const params = new URL(request.url).searchParams
  const compare = params.getAll('compare')

  if (compare.length) {
    const ids = [...new Set(z.array(z.string().min(1)).max(5).parse(compare))]
    if (!ids.every((id) => canReadPlant(token, id))) throw new ForbiddenError()

    const results = await Promise.allSettled(ids.map((id) => client.getPlant(id, false, canReadLocation(token, id), true)))
    const comparison = results.flatMap((result) => result.status === 'fulfilled' ? [result.value] : [])
    if (!comparison.length && results[0].status === 'rejected') throw results[0].reason
    for (const result of results) {
      if (result.status === 'rejected') console.warn('Comparison plant read failed', result.reason)
    }

    return { comparison }
  }

  const plantId = params.get('plant') || token.plant_id

  if (!canReadPlant(token, plantId)) {
    throw new ForbiddenError()
  }

  const dam = params.get('dam')
  if (dam !== null) {
    const month = z.string().regex(/^(?!0000)\d{4}-(0[1-9]|1[0-2])$/).parse(dam)
    return { damPrices: await client.getDamPrices(month) }
  }

  const documentPath = params.get('document')

  if (documentPath) {
    if (!isAssignedPlant(token, plantId) || documentPath.split('/')[0] !== plantId) {
      throw new ForbiddenError()
    }

    return {
      documentUrl: await client.getUploadFilePresignedUrl(documentPath),
    }
  }

  if (token.kind === 'auth' && (params.has('plants') || params.has('metadata'))) {
    return {
      plants: await client.getPlants([token.plant_id, ...Object.keys(token.reads)]),
    }
  }

  const granularity = params.get('granularity')
  const comparison = params.get('comparison') === '1'
  const includeDocuments = isAssignedPlant(token, plantId) && !comparison
  const includeLocation = canReadLocation(token, plantId)

  if (granularity) {
    return client.getPlantDataForGranularity(plantId, granularity, includeLocation)
  }

  return {
    ...await client.getPlant(plantId, includeDocuments, includeLocation, !comparison && params.get('gridHistory') !== '0'),
    reads: token.reads,
  }
}

export {
  isAssignedPlant,
  read,
}
