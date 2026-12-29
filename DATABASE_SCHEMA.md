# SMBM LAB MANAGER — Database Schema (Fixed Computer Assignment)

**Engine:** MongoDB 7.x / 8.x (Phase 2 backend target; simulated during development)  
**Architecture:** Windows Local Accounts (NO Active Directory, NO Windows Server)  
**Security Rule:** **Windows passwords are NEVER stored in any collection, cache, or audit log.**

---

## Core Collections

### 1. `computers`
- `_id: ObjectId`
- `hostname: string` (unique, e.g., `PC-01` .. `PC-31`)
- `deviceUuid: string` (unique, assigned upon authenticated enrollment)
- `publicKeyFingerprint: string`
- `enrollmentStatus: 'enrolled' | 'pending' | 'revoked'`
- `authVerified: boolean`
- `isSimulated: boolean`
- `groupId: string`
- `status: 'online' | 'offline' | 'locked' | 'warning' | 'maintenance'`
- `osEdition: string` (`Windows 11 Pro`)
- `osVersion: string`
- `clientVersion: string`
- `policyStatus: 'applied' | 'pending' | 'failed' | 'unsupported'`
- `lastHeartbeatAt: Date`

### 2. `student_accounts`
*NO `password` field exists in this schema.*
- `_id: ObjectId`
- `admissionNumber: string` (unique, indexed)
- `studentName: string`
- `className: string` (indexed, e.g., `"6"`, `"7"`, `"8"`..`"12"`)
- `section: string` (indexed, e.g., `"A"`, `"B"`, `"C"`)
- `username: string` (Windows local username; compound unique index `{ assignedComputerId: 1, username: 1 }`)
- `assignedComputerId: ObjectId` (ref: `computers`, required — **exactly ONE computer; `'all'` forbidden**)
- `accountType: 'standard_local'` (schema-enforced literal)
- `windowsNativeLogin: true` (schema-enforced literal)
- `accountStatus: 'active' | 'disabled'`
- `provisioningStatus: 'provisioned' | 'pending' | 'offline_queued' | 'failed'`
- `profilePath: string` (e.g., `C:\Users\arun6a`)
- `mustChangePasswordAtNextLogon: boolean`
- `lastPasswordResetAt?: Date`
- `previousAssignments: PreservedProfileRef[]`
- `timestamps: true`

### 3. `preserved_profiles`
*Append-only ledger ensuring old student files are never automatically deleted on computer reassignment.*
- `_id: ObjectId`
- `studentId: ObjectId` (ref: `student_accounts`)
- `admissionNumber: string`
- `username: string`
- `computerId: ObjectId` (old computer)
- `hostname: string`
- `profilePath: string`
- `preserved: true` (schema-enforced literal)
- `accountDisabledOnOldPc: boolean`
- `movedToComputerId: ObjectId`
- `movedAt: Date`
- `reason?: string`

### 4. `enrollment_tokens`
- `_id: ObjectId`
- `label: string`
- `tokenHash: string` (SHA-256 hash — raw token shown once only)
- `tokenPreview: string` (masked preview)
- `maxUses: number`
- `usedCount: number`
- `expiresAt: Date`
- `status: 'active' | 'expired' | 'revoked'`

### 5. `enrollment_requests`
- `_id: ObjectId`
- `hostname: string`
- `deviceUuid: string`
- `publicKeyFingerprint: string`
- `enrollmentTokenId: ObjectId`
- `status: 'pending' | 'approved' | 'rejected' | 'revoked'`
- `reviewedBy?: ObjectId`
- `reviewedAt?: Date`

### 6. `policies`, `classroom_modes`, `access_requests`, `activity_logs`, `settings`
- `activity_logs.metadata` is strictly sanitized — any password/secret keys are stripped before insertion (`passwordStored: false`, `credentialsRedacted: true`).
- `settings` enforces `accountModel: 'fixed_local_accounts'`, `activeDirectoryEnabled: false`, `preserveOldProfilesOnMove: true`, `neverStorePasswords: true`, `standardUsersOnly: true`.
