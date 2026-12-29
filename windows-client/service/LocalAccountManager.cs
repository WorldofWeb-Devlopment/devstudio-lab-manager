using System;
using System.Collections.Generic;
using System.DirectoryServices.AccountManagement;
using System.IO;
using System.Security.Principal;
using System.Text;

namespace SMBM.LabClient
{
    internal sealed class ProvisioningResult
    {
        public bool Success;
        public bool DryRun;
        public string ErrorCode;
        public string Message;
    }

    /// <summary>
    /// Supported Windows Local Account Manager using System.DirectoryServices.AccountManagement.
    ///
    /// SAFETY INVARIANTS:
    /// 1. Defaults to Dry-Run mode (enableLiveChanges = false). Live provisioning must be explicitly
    ///    enabled locally by an administrator on the target workstation (e.g., VIVEK-PC only).
    /// 2. Dry-Run records go to a separate .dryrun.json file so Dry-Run tests can never pollute
    ///    the real managed-accounts ledger.
    /// 3. In Live mode, existing accounts are NEVER overwritten on create, and modifications
    ///    (reset/enable/disable) require BOTH the Windows Principal.Description tag "SMBM-MANAGED:<adm>"
    ///    AND confirmed non-membership in the built-in Administrators group (S-1-5-32-544).
    /// 4. NEVER grants students Administrator privileges (adds strictly to Users SID S-1-5-32-545).
    /// 5. NEVER deletes user accounts or user profile directories (C:\Users\<username>).
    /// 6. NEVER logs or persists student passwords.
    /// </summary>
    internal sealed class LocalAccountManager
    {
        private const string ManagedPrefix = "SMBM-MANAGED:";
        private const string UsersGroupSid = "S-1-5-32-545";
        private const string AdminsGroupSid = "S-1-5-32-544";

        private static readonly HashSet<string> ReservedNames = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "administrator", "guest", "defaultaccount", "wdagutilityaccount",
            "system", "local service", "network service", "public",
            "all users", "default", "default user", "admin", "root"
        };

        private readonly bool enableLiveChanges;
        private readonly string ledgerPath;
        private readonly string activeLedgerPath;
        private readonly HashSet<string> managedUsers = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

        public LocalAccountManager(bool enableLiveChanges, string ledgerPath)
        {
            this.enableLiveChanges = enableLiveChanges;
            this.ledgerPath = ledgerPath;
            this.activeLedgerPath = enableLiveChanges ? ledgerPath : BuildDryRunLedgerPath(ledgerPath);
            LoadLedger(this.activeLedgerPath);
        }

        private static string BuildDryRunLedgerPath(string path)
        {
            if (string.IsNullOrEmpty(path)) return path;
            string dir = Path.GetDirectoryName(path);
            string name = Path.GetFileNameWithoutExtension(path);
            string ext = Path.GetExtension(path);
            return Path.Combine(dir ?? "", name + ".dryrun" + ext);
        }

        public bool IsLiveEnabled
        {
            get { return enableLiveChanges; }
        }

        private void LoadLedger(string path)
        {
            try
            {
                if (string.IsNullOrEmpty(path) || !File.Exists(path)) return;
                string[] lines = File.ReadAllLines(path, Encoding.UTF8);
                for (int i = 0; i < lines.Length; i++)
                {
                    string line = lines[i].Trim();
                    if (!string.IsNullOrEmpty(line))
                    {
                        managedUsers.Add(line.Split('|')[0]);
                    }
                }
            }
            catch
            {
                // Ignore read failure; live guard still enforces Principal.Description tag + non-admin SID check
            }
        }

        private void RecordManaged(string username, string admissionNumber)
        {
            managedUsers.Add(username);
            try
            {
                if (string.IsNullOrEmpty(activeLedgerPath)) return;
                string dir = Path.GetDirectoryName(activeLedgerPath);
                if (!string.IsNullOrEmpty(dir) && !Directory.Exists(dir)) Directory.CreateDirectory(dir);
                File.AppendAllText(
                    activeLedgerPath,
                    username + "|" + (admissionNumber ?? "") + "|" + DateTime.UtcNow.ToString("o") + Environment.NewLine,
                    Encoding.UTF8);
            }
            catch
            {
                // Non-fatal
            }
        }

        private static string ValidateUsername(string username)
        {
            if (string.IsNullOrEmpty(username)) return "Username is required.";
            string trimmed = username.Trim();
            if (trimmed.Length > 20) return "Windows username exceeds 20 characters.";
            if (ReservedNames.Contains(trimmed)) return "Reserved Windows account name is forbidden.";
            if (trimmed.EndsWith(".")) return "Username cannot end with a period.";
            string forbidden = "\\/\"[]:;|=,+*?<>@ \t\r\n";
            for (int i = 0; i < trimmed.Length; i++)
            {
                if (forbidden.IndexOf(trimmed[i]) >= 0) return "Username contains invalid Windows characters.";
            }
            return null;
        }

        public ProvisioningResult ExecuteJob(Dictionary<string, string> job)
        {
            string action = Get(job, "action");
            string username = Get(job, "username");
            string admission = Get(job, "admissionNumber");
            string studentName = Get(job, "studentName");
            string password = Get(job, "temporaryPassword");
            bool mustChange = string.Equals(Get(job, "mustChangePasswordAtNextLogon"), "true", StringComparison.OrdinalIgnoreCase);

            string userErr = ValidateUsername(username);
            if (userErr != null)
            {
                return Fail("INVALID_USERNAME", userErr, !enableLiveChanges);
            }

            if (action == "create_standard_local_user")
            {
                if (string.IsNullOrEmpty(password) || password.Length < 6)
                {
                    return Fail("INVALID_PASSWORD", "Temporary password missing or shorter than 6 characters.", !enableLiveChanges);
                }
                return CreateStandardLocalUser(username, admission, studentName, password, mustChange);
            }
            if (action == "reset_password")
            {
                if (string.IsNullOrEmpty(password) || password.Length < 6)
                {
                    return Fail("INVALID_PASSWORD", "Temporary password missing or shorter than 6 characters.", !enableLiveChanges);
                }
                return ResetPassword(username, admission, password, mustChange);
            }
            if (action == "enable_account")
            {
                return SetEnabled(username, true);
            }
            if (action == "disable_account")
            {
                return SetEnabled(username, false);
            }
            return Fail("UNSUPPORTED_ACTION", "Unsupported provisioning action: " + action, !enableLiveChanges);
        }

        private ProvisioningResult CreateStandardLocalUser(string username, string admission, string displayName, string password, bool mustChange)
        {
            if (!enableLiveChanges)
            {
                RecordManaged(username, admission);
                return OkDryRun("DRY-RUN: Validated standard local user '" + username + "' (Users SID only, no admin rights, password not stored, OS untouched).");
            }

            try
            {
                using (PrincipalContext ctx = new PrincipalContext(ContextType.Machine))
                {
                    UserPrincipal existing = UserPrincipal.FindByIdentity(ctx, username);
                    if (existing != null)
                    {
                        existing.Dispose();
                        return Fail("ACCOUNT_EXISTS", "Windows account '" + username + "' already exists. Existing accounts are never modified or overwritten.", false);
                    }

                    using (UserPrincipal user = new UserPrincipal(ctx))
                    {
                        user.SamAccountName = username;
                        user.DisplayName = string.IsNullOrEmpty(displayName) ? username : displayName;
                        user.Description = ManagedPrefix + admission;
                        user.SetPassword(password);
                        user.Enabled = true;
                        user.PasswordNeverExpires = false;
                        user.UserCannotChangePassword = false;
                        if (mustChange) user.ExpirePasswordNow();
                        user.Save();

                        // Add strictly to standard Users group (S-1-5-32-545)
                        SecurityIdentifier usersSid = new SecurityIdentifier(UsersGroupSid);
                        using (GroupPrincipal usersGroup = GroupPrincipal.FindByIdentity(ctx, IdentityType.Sid, usersSid.Value))
                        {
                            if (usersGroup != null && !usersGroup.Members.Contains(user))
                            {
                                usersGroup.Members.Add(user);
                                usersGroup.Save();
                            }
                        }

                        // Explicit guard: verify account is NEVER a member of Administrators (S-1-5-32-544)
                        if (IsMemberOfAdministrators(ctx, user))
                        {
                            using (GroupPrincipal adminsGroup = GroupPrincipal.FindByIdentity(ctx, IdentityType.Sid, AdminsGroupSid))
                            {
                                if (adminsGroup != null && adminsGroup.Members.Contains(user))
                                {
                                    adminsGroup.Members.Remove(user);
                                    adminsGroup.Save();
                                }
                            }
                        }
                    }
                }
                RecordManaged(username, admission);
                return OkLive("Created standard local user '" + username + "' (Users group only; C:\\Users\\" + username + " initializes on first Windows native login).");
            }
            catch (Exception ex)
            {
                return Fail("WINDOWS_API_ERROR", "Failed to create local user: " + ex.Message, false);
            }
        }

        private ProvisioningResult ResetPassword(string username, string admission, string password, bool mustChange)
        {
            if (!enableLiveChanges)
            {
                if (!managedUsers.Contains(username))
                {
                    return Fail("UNMANAGED_ACCOUNT_REFUSED", "DRY-RUN safety check refused reset on unmanaged account '" + username + "'.", true);
                }
                return OkDryRun("DRY-RUN: Verified transient password reset for managed account '" + username + "' (password not stored, OS untouched).");
            }

            try
            {
                using (PrincipalContext ctx = new PrincipalContext(ContextType.Machine))
                using (UserPrincipal user = UserPrincipal.FindByIdentity(ctx, username))
                {
                    if (user == null) return Fail("ACCOUNT_NOT_FOUND", "Managed account '" + username + "' does not exist on this PC.", false);
                    if (IsMemberOfAdministrators(ctx, user))
                    {
                        return Fail("ADMIN_ACCOUNT_REFUSED", "Refused to modify administrator account '" + username + "'.", false);
                    }
                    if (!IsStrictlyManaged(user))
                    {
                        return Fail("UNMANAGED_ACCOUNT_REFUSED", "Refused to modify unmanaged Windows account '" + username + "'.", false);
                    }
                    user.SetPassword(password);
                    if (mustChange) user.ExpirePasswordNow();
                    user.Save();
                }
                return OkLive("Password reset completed for managed account '" + username + "' (password not stored).");
            }
            catch (Exception ex)
            {
                return Fail("WINDOWS_API_ERROR", "Failed to reset password: " + ex.Message, false);
            }
        }

        private ProvisioningResult SetEnabled(string username, bool enabled)
        {
            if (!enableLiveChanges)
            {
                if (!managedUsers.Contains(username))
                {
                    return Fail("UNMANAGED_ACCOUNT_REFUSED", "DRY-RUN safety check refused status change on unmanaged account '" + username + "'.", true);
                }
                return OkDryRun("DRY-RUN: Verified " + (enabled ? "enable" : "disable") + " for managed account '" + username + "' (files preserved, OS untouched).");
            }

            try
            {
                using (PrincipalContext ctx = new PrincipalContext(ContextType.Machine))
                using (UserPrincipal user = UserPrincipal.FindByIdentity(ctx, username))
                {
                    if (user == null) return Fail("ACCOUNT_NOT_FOUND", "Managed account '" + username + "' does not exist on this PC.", false);
                    if (IsMemberOfAdministrators(ctx, user))
                    {
                        return Fail("ADMIN_ACCOUNT_REFUSED", "Refused to modify administrator account '" + username + "'.", false);
                    }
                    if (!IsStrictlyManaged(user))
                    {
                        return Fail("UNMANAGED_ACCOUNT_REFUSED", "Refused to modify unmanaged Windows account '" + username + "'.", false);
                    }
                    user.Enabled = enabled;
                    user.Save();
                }
                return OkLive("Account '" + username + "' " + (enabled ? "enabled" : "disabled") + ". Existing user profile and files preserved.");
            }
            catch (Exception ex)
            {
                return Fail("WINDOWS_API_ERROR", "Failed to update account state: " + ex.Message, false);
            }
        }

        private static bool IsMemberOfAdministrators(PrincipalContext ctx, UserPrincipal user)
        {
            using (GroupPrincipal adminsGroup = GroupPrincipal.FindByIdentity(ctx, IdentityType.Sid, AdminsGroupSid))
            {
                if (adminsGroup == null) return false;
                return adminsGroup.Members.Contains(user);
            }
        }

        private bool IsStrictlyManaged(UserPrincipal user)
        {
            // Live mode ALWAYS requires the SMBM-MANAGED: marker directly on the Windows SAM Description field.
            return !string.IsNullOrEmpty(user.Description)
                && user.Description.StartsWith(ManagedPrefix, StringComparison.OrdinalIgnoreCase);
        }

        private static ProvisioningResult OkLive(string msg)
        {
            ProvisioningResult r = new ProvisioningResult();
            r.Success = true; r.DryRun = false; r.Message = msg;
            return r;
        }

        private static ProvisioningResult OkDryRun(string msg)
        {
            ProvisioningResult r = new ProvisioningResult();
            r.Success = true; r.DryRun = true; r.Message = msg;
            return r;
        }

        private static ProvisioningResult Fail(string code, string msg, bool dryRun)
        {
            ProvisioningResult r = new ProvisioningResult();
            r.Success = false; r.DryRun = dryRun; r.ErrorCode = code; r.Message = msg;
            return r;
        }

        private static string Get(Dictionary<string, string> map, string key)
        {
            string val;
            if (map != null && map.TryGetValue(key, out val) && val != null) return val;
            return "";
        }
    }
}
