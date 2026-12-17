import path from 'node:path'
import * as grpc from '@grpc/grpc-js'
import * as protoLoader from '@grpc/proto-loader'
import { callControl } from '../../../../internal/env-tunnel'
import {
  managedAfsAddress, managedAfsCredentials, managedAfsReply, managedAfsRequest,
  type ManagedAfsRequest,
} from '../../../../internal/env-tunnel/managed-afs'
import { openControlStream } from '../env-gateway/registry'

export interface AfsEnvironment {
  environmentId: string
  isBuiltin: boolean
}

export type ManagedAfsTransport = (
  placement: AfsEnvironment,
  request: ManagedAfsRequest,
  deadline?: number,
) => Promise<unknown>

export function createManagedAfsTransport(env = process.env): ManagedAfsTransport {
  let pkg: grpc.GrpcObject
  let credentials: grpc.ChannelCredentials
  let controller: InstanceType<grpc.ServiceClientConstructor>

  function local(request: ManagedAfsRequest, deadline: number) {
    if (!pkg) {
      const proto = env.AFS_PROTO_PATH || path.resolve(process.cwd(), 'proto/afs.proto')
      pkg = grpc.loadPackageDefinition(protoLoader.loadSync(proto, {
        keepCase: true, longs: String, enums: String, defaults: true,
      })).afs as grpc.GrpcObject
    }
    if (!credentials) {
      const { ca, cert, key } = managedAfsCredentials(env)
      credentials = grpc.credentials.createSsl(ca, key, cert)
    }
    const attachment = request.method === 'ApplyAttachment'
    const service = (attachment ? pkg.ManagedFuseService : pkg.ManagedControllerService) as grpc.ServiceClientConstructor
    const addr = managedAfsAddress(request, env)
    const client = attachment ? new service(addr, credentials) : (controller ??= new service(addr, credentials))
    const meta = new grpc.Metadata()
    if ('providerId' in request) meta.set('x-afs-provider-id', request.providerId)
    return new Promise((resolve, reject) => {
      client[request.method](request.input, meta, { deadline }, (error: grpc.ServiceError | null, result: unknown) => {
        if (attachment) client.close()
        if (error) return reject(error)
        try { resolve(managedAfsReply(request, result)) }
        catch (failure) { reject(failure) }
      })
    })
  }

  return async (placement, raw, deadline = Date.now() + 12_000) => {
    const request = managedAfsRequest(raw)
    const timeout = deadline - Date.now()
    if (timeout <= 0) throw new Error('Managed AFS deadline exceeded')
    if (placement.isBuiltin) return local(request, deadline)
    const stream = openControlStream(placement.environmentId, 'afsctl')
    if (!stream) throw new Error('Managed AFS runner unavailable')
    const reply = await callControl(stream, request, timeout)
    if (reply && typeof reply === 'object' && 'error' in reply) {
      throw new Error('Managed AFS runner rejected the request')
    }
    return reply
  }
}
