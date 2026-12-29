# SMBM LAB MANAGER

Centralized school computer lab management platform using the **Fixed Computer Assignment** model with **Windows Local Accounts**.

- **No Active Directory or Windows Server required**
- **Exactly one assigned computer per student** (multiple students from different classes share a computer via separate Windows local accounts & profiles, e.g., `Class 6A - Arun - PC-01`, `Class 7A - Ravi - PC-01`, `Class 8A - Priya - PC-01`)
- **Students sign in through Windows native login**
- **Windows passwords are never stored in the database or logs**
- **Old student profiles are always preserved when reassigning computers**
- **Runs in Simulation Mode during development (does not modify live computers)**

## Navigation (5 Menus)
1. **Computers** — View enrolled PCs, assigned students per PC, preserved profiles, and authenticated client enrollment
2. **Students** — Add Student, Bulk Excel Import (`.xlsx`), filter by Class & Section, Reset Password, Enable/Disable, Change Assigned Computer
3. **Permissions** — Classroom mode presets, 10 Windows lab permissions, and pending student access requests
4. **History** — Sanitized audit trail (zero passwords logged) and preserved profiles ledger
5. **Settings** — Server/enrollment config, locked security invariants, appearance, and RBAC matrix

## Quick Start

```bash
cd admin-dashboard
npm install
npm run dev
```

## Build & Verify

```bash
# Typecheck + production build
cd admin-dashboard
npm run typecheck
npm run build

# Automated Fixed Computer Assignment & security invariant tests
node --test tests/fixed-assignment.test.mjs
```
