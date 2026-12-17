import path from 'node:path'
import * as grpc from '@grpc/grpc-js'
import * as protoLoader from '@grpc/proto-loader'
import {
  managedAfsAddress, managedAfsCredentials, managedAfsReply, managedAfsRequest,
} from '../../internal/env-tunnel/managed-afs'

let pkg: grpc.GrpcObject
let credentials: grpc.ChannelCredentials
let controller: InstanceType<grpc.ServiceClientConstructor>

export async function handleManagedAfsControl(raw: unknown): Promise<unknown> {
  const request = managedAfsRequest(raw)
  if (!pkg) {
    const proto = process.env.AFS_PROTO_PATH || path.resolve(process.cwd(), 'proto/afs.proto')
    pkg = grpc.loadPackageDefinition(protoLoader.loadSync(proto, {
      keepCase: true, longs: String, enums: String, defaults: true,
    })).afs as grpc.GrpcObject
  }
  if (!credentials) {
    const { ca, cert, key } = managedAfsCredentials(process.env)
    credentials = grpc.credentials.createSsl(ca, key, cert)
  }
  const attachment = request.method === 'ApplyAttachment'
  const service = (attachment ? pkg.ManagedFuseService : pkg.ManagedControllerService) as grpc.ServiceClientConstructor
  const addr = managedAfsAddress(request, process.env)
  const client = attachment ? new service(addr, credentials) : (controller ??= new service(addr, credentials))
  const meta = new grpc.Metadata()
  if ('providerId' in request) meta.set('x-afs-provider-id', request.providerId)
  return new Promise((resolve, reject) => {
    client[request.method](request.input, meta, { deadline: Date.now() + 10_000 },
      (error: grpc.ServiceError | null, result: unknown) => {
        if (attachment) client.close()
        if (error) return reject(error)
        try { resolve(managedAfsReply(request, result)) }
        catch (failure) { reject(failure) }
      })
  })
}
