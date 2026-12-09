import { raw } from 'objection'

import { removeMrfSteps } from '@/apps/formsg/triggers/new-submission/remove-mrf-steps'
import { expandIfThenBlockDeletions } from '@/apps/toolbox/actions/if-then/infra/end-step-utils'
import {
  repairEndStepsOnDeleteStep,
  upgradeIfThenV1BlocksIfEnabled,
} from '@/apps/toolbox/common/validate-end-step'
import { hasStepReference } from '@/helpers/check-step-parameters'
import Flow from '@/models/flow'
import Step from '@/models/step'
import type User from '@/models/user'

export interface DeleteStepInput {
  user: User
  pipeId: string
  stepId: string
}

export async function deleteStepService({
  user,
  pipeId,
  stepId,
}: DeleteStepInput): Promise<Flow> {
  return Step.transaction(async (trx) => {
    await trx.raw('SET TRANSACTION ISOLATION LEVEL SERIALIZABLE;')

    const step = await user
      .withAccessibleSteps({ requiredRole: 'editor', trx })
      .withGraphFetched('flow')
      .findOne({ 'steps.id': stepId, 'steps.flow_id': pipeId })

    if (!step) {
      throw new Error('Step not found')
    }

    const flow = step.flow

    // Mirrors the editor's deleteStep so if-then blocks stay consistent: the
    // whole block is deleted together and surviving blocks get their end steps
    // repaired.
    await upgradeIfThenV1BlocksIfEnabled(
      trx,
      flow,
      await flow.$relatedQuery('steps', trx).orderBy('position', 'asc'),
      new Set([stepId]),
    )
    const stepsBeforeDelete = await flow
      .$relatedQuery('steps', trx)
      .orderBy('position', 'asc')

    const { expandedIds } = expandIfThenBlockDeletions(stepsBeforeDelete, [
      stepId,
    ])
    const stepsToDelete = stepsBeforeDelete.filter((s) => expandedIds.has(s.id))

    if (stepsToDelete.length === 1 && stepsToDelete[0].type === 'trigger') {
      if (step.appKey === 'formsg' && step.key === 'newSubmission') {
        await removeMrfSteps(flow.id, trx)
      }

      const allSteps = stepsBeforeDelete.filter((s) => s.id !== stepId)
      const stepsToInvalidate = getStepsToInvalidate(
        allSteps,
        new Set([stepId]),
      )
      await Step.query(trx)
        .findByIds(stepsToInvalidate)
        .patch({ status: 'incomplete' })

      await step.$query(trx).delete()
      await flow.$relatedQuery('steps', trx).insert({
        key: null,
        appKey: null,
        type: 'trigger',
        position: 1,
        parameters: {},
        connectionId: null,
      })
    } else {
      if (
        !stepsToDelete.every(
          (s, index) =>
            (index === 0 ||
              s.position === stepsToDelete[index - 1].position + 1) &&
            s.type === 'action',
        )
      ) {
        throw new Error('Must delete contiguous action steps')
      }

      const stepIds = stepsToDelete.map((s) => s.id)
      const allSteps = stepsBeforeDelete.filter((s) => !expandedIds.has(s.id))
      const stepsToInvalidate = getStepsToInvalidate(allSteps, new Set(stepIds))
      await Step.query(trx)
        .findByIds(stepsToInvalidate)
        .patch({ status: 'incomplete' })

      await Step.query(trx).findByIds(stepIds).delete()

      await flow
        .$relatedQuery('steps', trx)
        .where(
          'position',
          '>',
          stepsToDelete[stepsToDelete.length - 1].position,
        )
        .patch({ position: raw(`position - ${stepsToDelete.length}`) })
    }

    await repairEndStepsOnDeleteStep({ trx, flow, stepsBeforeDelete })

    await flow.patchLastUpdated({
      flowId: flow.id,
      updatedBy: user.id,
      trx,
    })

    return flow
      .$query(trx)
      .withGraphJoined('steps')
      .orderBy('steps.position', 'asc')
  })
}

function getStepsToInvalidate(
  steps: Step[],
  deletedIds: Set<string>,
): string[] {
  const stepsToInvalidate = []
  for (const s of steps) {
    if (hasStepReference(s.parameters, deletedIds)) {
      stepsToInvalidate.push(s.id)
    }
  }
  return stepsToInvalidate
}
