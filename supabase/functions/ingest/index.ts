import { serve } from './server.ts'
import { withPayments } from './payments.ts'
import { read } from './read.ts'
import { write } from './write.ts'
import { receiveEmail } from './email.ts'

serve({ GET: withPayments(read), POST: withPayments(write) }, receiveEmail)
