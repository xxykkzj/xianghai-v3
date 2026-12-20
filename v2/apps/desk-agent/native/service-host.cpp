// SCM/process/ACL host only; pairing, network and device logic stay in TS.
#include "platform.h"
#include "payload-hash.h"
#include <atomic>
#include <sstream>
#include <utility>

namespace {
constexpr DWORD readyBudgetMs = 30000;
constexpr DWORD stopBudgetMs = 20000;
std::wstring serviceName;
fs::path dataDirectory;
SERVICE_STATUS_HANDLE statusHandle = nullptr;
SERVICE_STATUS status{};
Handle stopEvent;
std::atomic<bool> stopRequested{false};

void validName(const std::wstring& name) {
  const std::wstring prefix = L"XiangHaiDeskAgent-Test-";
  if (name == L"XiangHaiDeskAgent") return;
  require(name.starts_with(prefix) && name.size() > prefix.size() && name.size() <= prefix.size() + 32, ERROR_INVALID_NAME);
  for (auto ch : name.substr(prefix.size())) require((ch >= L'0' && ch <= L'9') || (ch >= L'a' && ch <= L'z') ||
                                                  (ch >= L'A' && ch <= L'Z'), ERROR_INVALID_NAME);
}
fs::path knownFolder(REFKNOWNFOLDERID id) {
  PWSTR value = nullptr;
  require(SUCCEEDED(SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, nullptr, &value)), ERROR_PATH_NOT_FOUND);
  fs::path result(value); CoTaskMemFree(value); return result;
}
void managedRoot(const fs::path& path, REFKNOWNFOLDERID folder) {
  auto absolute = fs::path(fullPath(path));
  // Direct child only: no writable/custom ancestor, network share or relative traversal.
  require(path.is_absolute() && equalPath(absolute.parent_path(), knownFolder(folder)) &&
          !absolute.filename().empty() && absolute.filename() != L"." && absolute.filename() != L"..", ERROR_INVALID_NAME);
  require(absolute.filename().wstring().find_first_of(L"\"<>:|?*") == std::wstring::npos, ERROR_INVALID_NAME);
  noReparse(absolute);
}
std::wstring sidFor(const std::wstring& name) {
  std::wstring account = L"NT SERVICE\\" + name;
  DWORD sidLength = 0, domainLength = 0; SID_NAME_USE kind{};
  LookupAccountNameW(nullptr, account.c_str(), nullptr, &sidLength, nullptr, &domainLength, &kind);
  require(GetLastError() == ERROR_INSUFFICIENT_BUFFER);
  std::vector<unsigned char> bytes(sidLength);
  std::vector<wchar_t> domain(domainLength);
  require(LookupAccountNameW(nullptr, account.c_str(), bytes.data(), &sidLength, domain.data(), &domainLength, &kind) != FALSE);
  LPWSTR text = nullptr; require(ConvertSidToStringSidW(bytes.data(), &text) != FALSE);
  std::wstring result(text); LocalFree(text); return result;
}
std::wstring acl(const std::wstring& sid, bool writable) {
  return L"D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;RC;;;OW)" + (sid.empty() ? L"" :
         L"(A;OICI;" + std::wstring(writable ? L"0x1301bf" : L"0x1200a9") + L";;;" + sid + L")");
}
void setAcl(const fs::path& path, const std::wstring& descriptor) {
  noReparse(path);
  PSECURITY_DESCRIPTOR sd = nullptr;
  require(ConvertStringSecurityDescriptorToSecurityDescriptorW(descriptor.c_str(), SDDL_REVISION_1, &sd, nullptr) != FALSE);
  PACL dacl = nullptr; BOOL present = FALSE, defaulted = FALSE;
  if (!GetSecurityDescriptorDacl(sd, &present, &dacl, &defaulted)) { DWORD error = GetLastError(); LocalFree(sd); throw Failure{error}; }
  DWORD error = SetNamedSecurityInfoW(const_cast<wchar_t*>(path.c_str()), SE_FILE_OBJECT,
                                     DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                                     nullptr, nullptr, dacl, nullptr);
  LocalFree(sd); require(error == ERROR_SUCCESS, error);
}
void createDirectory(const fs::path& path, const std::wstring& descriptor) {
  PSECURITY_DESCRIPTOR sd = nullptr;
  require(ConvertStringSecurityDescriptorToSecurityDescriptorW(descriptor.c_str(), SDDL_REVISION_1, &sd, nullptr) != FALSE);
  SECURITY_ATTRIBUTES attributes{sizeof(SECURITY_ATTRIBUTES), sd, FALSE};
  BOOL created = CreateDirectoryW(path.c_str(), &attributes); DWORD error = GetLastError();
  LocalFree(sd); require(created != FALSE, error);
}
void writeBytes(const fs::path& path, const void* bytes, DWORD size) {
  Handle file(CreateFileW(path.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr));
  require(file.value != INVALID_HANDLE_VALUE);
  DWORD written = 0;
  require(WriteFile(file.value, bytes, size, &written, nullptr) && written == size);
  require(FlushFileBuffers(file.value) != FALSE);
}
std::string marker(const std::wstring& name) {
  return "HMS_DESK_AGENT_V1\n" + std::string(name.begin(), name.end()) + "\n" +
         std::string(payloadHash, payloadHash + 64) + "\n";
}
void verifyMarker(const fs::path& path, const std::wstring& name) {
  auto bytes = readFile(path / L".hms-install"); auto expected = marker(name);
  require(std::string(bytes.begin(), bytes.end()) == expected, ERROR_INVALID_DATA);
}
fs::path payloadPath(const fs::path& root) { return root / (L"runtime-" + std::wstring(payloadHash).substr(0, 16)) / L"desk-agent.exe"; }
void safeLog(const char* event, DWORD code = 0) noexcept {
  auto path = dataDirectory / L"logs" / L"service.log";
  HANDLE file = CreateFileW(path.c_str(), FILE_APPEND_DATA, FILE_SHARE_READ, nullptr, OPEN_ALWAYS, FILE_ATTRIBUTE_NORMAL, nullptr);
  if (file == INVALID_HANDLE_VALUE) return;
  SYSTEMTIME now{}; GetSystemTime(&now);
  char line[160]{};
  int length = snprintf(line, sizeof(line), "%04u-%02u-%02uT%02u:%02u:%02uZ %s code=%lu\r\n",
    now.wYear, now.wMonth, now.wDay, now.wHour, now.wMinute, now.wSecond, event, static_cast<unsigned long>(code));
  DWORD written = 0;
  if (length > 0 && length < static_cast<int>(sizeof(line))) WriteFile(file, line, static_cast<DWORD>(length), &written, nullptr);
  CloseHandle(file);
}
void report(DWORD state, DWORD error = NO_ERROR) {
  status.dwServiceType = SERVICE_WIN32_OWN_PROCESS;
  status.dwCurrentState = state;
  status.dwControlsAccepted = state == SERVICE_RUNNING ? SERVICE_ACCEPT_STOP | SERVICE_ACCEPT_SHUTDOWN | SERVICE_ACCEPT_PRESHUTDOWN : 0;
  status.dwWin32ExitCode = error;
  status.dwWaitHint = state == SERVICE_START_PENDING ? readyBudgetMs : state == SERVICE_STOP_PENDING ? stopBudgetMs + 2000 : 0;
  status.dwCheckPoint = (state == SERVICE_START_PENDING || state == SERVICE_STOP_PENDING) ? status.dwCheckPoint + 1 : 0;
  require(SetServiceStatus(statusHandle, &status) != FALSE);
}
DWORD WINAPI handler(DWORD control, DWORD, LPVOID, LPVOID) {
  if (control == SERVICE_CONTROL_STOP || control == SERVICE_CONTROL_SHUTDOWN || control == SERVICE_CONTROL_PRESHUTDOWN) {
    stopRequested.store(true);
    if (stopEvent.value) SetEvent(stopEvent.value);
    return NO_ERROR;
  }
  if (control == SERVICE_CONTROL_INTERROGATE) return NO_ERROR;
  return ERROR_CALL_NOT_IMPLEMENTED;
}
std::vector<wchar_t> childEnvironment() {
  // No inherited NODE_OPTIONS, NODE_PATH, npm hooks, proxy credentials or interactive PATH.
  auto windows = knownFolder(FOLDERID_Windows).wstring();
  auto temp = (dataDirectory / L"temp").wstring();
  std::vector<std::wstring> values{
    L"PATH=" + windows + L"\\System32", L"SystemRoot=" + windows,
    L"TEMP=" + temp, L"TMP=" + temp, L"WINDIR=" + windows};
  std::vector<wchar_t> result;
  for (const auto& entry : values) { result.insert(result.end(), entry.begin(), entry.end()); result.push_back(0); }
  result.push_back(0); return result;
}
void runChild() {
  auto executable = payloadPath(modulePath().parent_path());
  noReparse(executable);
  require(fileHash(executable) == payloadHash, ERROR_CRC);
  Handle job(CreateJobObjectW(nullptr, nullptr)); require(job.value != nullptr);
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{};
  limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  require(SetInformationJobObject(job.value, JobObjectExtendedLimitInformation, &limits, sizeof(limits)) != FALSE);
  SECURITY_ATTRIBUTES inherited{sizeof(SECURITY_ATTRIBUTES), nullptr, TRUE};
  HANDLE inputRead = nullptr, inputWrite = nullptr, outputRead = nullptr, outputWrite = nullptr;
  require(CreatePipe(&inputRead, &inputWrite, &inherited, 0) != FALSE);
  Handle inRead(inputRead), inWrite(inputWrite);
  require(SetHandleInformation(inWrite.value, HANDLE_FLAG_INHERIT, 0) != FALSE);
  require(CreatePipe(&outputRead, &outputWrite, &inherited, 0) != FALSE);
  Handle outRead(outputRead), outWrite(outputWrite);
  require(SetHandleInformation(outRead.value, HANDLE_FLAG_INHERIT, 0) != FALSE);
  Handle nullError(CreateFileW(L"NUL", GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, &inherited, OPEN_EXISTING, 0, nullptr));
  require(nullError.value != INVALID_HANDLE_VALUE);
  SIZE_T attributeSize = 0;
  InitializeProcThreadAttributeList(nullptr, 1, 0, &attributeSize);
  std::vector<unsigned char> storage(attributeSize);
  auto* attributes = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(storage.data());
  require(InitializeProcThreadAttributeList(attributes, 1, 0, &attributeSize) != FALSE);
  struct DeleteAttributes { LPPROC_THREAD_ATTRIBUTE_LIST value; ~DeleteAttributes() { DeleteProcThreadAttributeList(value); } } cleanup{attributes};
  HANDLE inheritedHandles[]{inRead.value, outWrite.value, nullError.value};
  require(UpdateProcThreadAttribute(attributes, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
                                    inheritedHandles, sizeof(inheritedHandles), nullptr, nullptr) != FALSE);
  STARTUPINFOEXW startup{}; startup.StartupInfo.cb = sizeof(startup);
  startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
  startup.StartupInfo.hStdInput = inRead.value; startup.StartupInfo.hStdOutput = outWrite.value;
  startup.StartupInfo.hStdError = nullError.value; startup.lpAttributeList = attributes;
  auto command = quote(executable.wstring()) + L" --service-child --data-dir " + quote(dataDirectory.wstring()) +
    (serviceName.starts_with(L"XiangHaiDeskAgent-Test-") ? L" --test-mode" : L"");
  auto environment = childEnvironment(); PROCESS_INFORMATION process{};
  require(CreateProcessW(executable.c_str(), command.data(), nullptr, nullptr, TRUE,
                         CREATE_SUSPENDED | CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT,
                         environment.data(), executable.parent_path().c_str(), &startup.StartupInfo, &process) != FALSE);
  Handle child(process.hProcess), thread(process.hThread);
  // Until assignment succeeds, this suspended process must never be left outside the job.
  if (!AssignProcessToJobObject(job.value, child.value)) {
    DWORD error = GetLastError(); TerminateProcess(child.value, error); WaitForSingleObject(child.value, 5000); throw Failure{error};
  }
  require(ResumeThread(thread.value) != static_cast<DWORD>(-1));
  thread.reset(); inRead.reset(); outWrite.reset(); nullError.reset();
  bool ready = false;
  std::string control;
  ULONGLONG start = GetTickCount64(), checkpoint = start;
  while (!ready && !stopRequested.load()) {
    require(WaitForSingleObject(child.value, 0) == WAIT_TIMEOUT, ERROR_PROCESS_ABORTED);
    DWORD available = 0;
    require(PeekNamedPipe(outRead.value, nullptr, 0, nullptr, &available, nullptr) != FALSE);
    if (available) {
      char chunk[64]{}; DWORD read = 0;
      require(ReadFile(outRead.value, chunk, std::min<DWORD>(available, sizeof(chunk)), &read, nullptr) != FALSE);
      control.append(chunk, read);
      require(control.size() <= 64 && std::string("READY\n").starts_with(control), ERROR_INVALID_DATA);
      ready = control == "READY\n";
    }
    require(GetTickCount64() - start < readyBudgetMs, ERROR_SERVICE_REQUEST_TIMEOUT);
    if (GetTickCount64() - checkpoint > 1000) { report(SERVICE_START_PENDING); checkpoint = GetTickCount64(); }
    if (!ready) WaitForSingleObject(stopEvent.value, 50);
  }
  if (ready && !stopRequested.load()) {
    report(SERVICE_RUNNING); safeLog("CHILD_READY");
    HANDLE waits[]{stopEvent.value, child.value};
    auto result = WaitForMultipleObjects(2, waits, FALSE, INFINITE);
    require(result == WAIT_OBJECT_0, ERROR_PROCESS_ABORTED);
  }
  report(SERVICE_STOP_PENDING); safeLog("STOP_REQUESTED");
  DWORD written = 0;
  // Five bytes cannot fill the empty control pipe; no business payloads use this channel.
  WriteFile(inWrite.value, "STOP\n", 5, &written, nullptr);
  inWrite.reset(); // EOF is also a stop signal.
  start = GetTickCount64(); checkpoint = start;
  while (WaitForSingleObject(child.value, 100) == WAIT_TIMEOUT && GetTickCount64() - start < stopBudgetMs) {
    if (GetTickCount64() - checkpoint > 1000) { report(SERVICE_STOP_PENDING); checkpoint = GetTickCount64(); }
  }
  if (WaitForSingleObject(child.value, 0) == WAIT_TIMEOUT) safeLog("STOP_BUDGET_EXPIRED");
  else {
    DWORD code = 0; GetExitCodeProcess(child.value, &code); safeLog("CHILD_EXIT", code);
  }
  // Also kills descendants left behind after a cooperative child exit.
  require(TerminateJobObject(job.value, ERROR_PROCESS_ABORTED) != FALSE);
  require(WaitForSingleObject(child.value, 5000) == WAIT_OBJECT_0, ERROR_TIMEOUT);
  start = GetTickCount64();
  for (;;) {
    JOBOBJECT_BASIC_ACCOUNTING_INFORMATION accounting{};
    require(QueryInformationJobObject(job.value, JobObjectBasicAccountingInformation, &accounting, sizeof(accounting), nullptr) != FALSE);
    if (accounting.ActiveProcesses == 0) break;
    require(GetTickCount64() - start < 5000, ERROR_TIMEOUT); Sleep(20);
  }
  job.reset(); safeLog("JOB_CLOSED");
}
void WINAPI serviceMain(DWORD, LPWSTR*) {
  statusHandle = RegisterServiceCtrlHandlerExW(serviceName.c_str(), handler, nullptr);
  if (!statusHandle) return;
  DWORD error = NO_ERROR;
  try {
    report(SERVICE_START_PENDING);
    stopEvent.reset(CreateEventW(nullptr, TRUE, FALSE, nullptr)); require(stopEvent.value != nullptr);
    if (stopRequested.load()) SetEvent(stopEvent.value);
    managedRoot(dataDirectory, FOLDERID_ProgramData);
    verifyMarker(dataDirectory, serviceName);
    runChild();
  } catch (const Failure& failure) { error = failure.code; safeLog("SERVICE_FAILED", error); }
    catch (...) { error = ERROR_UNHANDLED_EXCEPTION; safeLog("SERVICE_FAILED", error); }
  try { report(SERVICE_STOPPED, error); } catch (...) { /* SCM may already be unavailable during shutdown. */ }
}
void waitState(SC_HANDLE service, DWORD desired, DWORD budget = 40000) {
  ULONGLONG start = GetTickCount64(); SERVICE_STATUS_PROCESS current{}; DWORD needed = 0;
  do {
    require(QueryServiceStatusEx(service, SC_STATUS_PROCESS_INFO, reinterpret_cast<LPBYTE>(&current), sizeof(current), &needed) != FALSE);
    if (current.dwCurrentState == desired) return;
    if (desired == SERVICE_RUNNING && current.dwCurrentState == SERVICE_STOPPED) throw Failure{current.dwWin32ExitCode ? current.dwWin32ExitCode : ERROR_SERVICE_NOT_ACTIVE};
    Sleep(100);
  } while (GetTickCount64() - start < budget);
  throw Failure{ERROR_TIMEOUT};
}
void stopService(SC_HANDLE service) {
  SERVICE_STATUS_PROCESS current{}; DWORD needed = 0;
  require(QueryServiceStatusEx(service, SC_STATUS_PROCESS_INFO, reinterpret_cast<LPBYTE>(&current), sizeof(current), &needed) != FALSE);
  if (current.dwCurrentState == SERVICE_STOPPED) return;
  SERVICE_STATUS ignored{};
  require(ControlService(service, SERVICE_CONTROL_STOP, &ignored) != FALSE);
  waitState(service, SERVICE_STOPPED);
}
void install(const std::wstring& name, const fs::path& root, const fs::path& data) {
  managedRoot(root, FOLDERID_ProgramFiles); managedRoot(data, FOLDERID_ProgramData);
  require(!fs::exists(root) && !fs::exists(data), ERROR_ALREADY_EXISTS);
  ServiceHandle manager(OpenSCManagerW(nullptr, nullptr, SC_MANAGER_CREATE_SERVICE));
  auto command = quote((root / L"host.exe").wstring()) + L" --service " + quote(name) + L" " + quote(data.wstring());
  ServiceHandle service(CreateServiceW(manager.value, name.c_str(), L"香海客房设备桥接", SERVICE_ALL_ACCESS,
    SERVICE_WIN32_OWN_PROCESS, SERVICE_AUTO_START, SERVICE_ERROR_NORMAL, command.c_str(), nullptr, nullptr, nullptr,
    L"NT AUTHORITY\\LocalService", nullptr));
  bool rootCreated = false, dataCreated = false;
  try {
    SERVICE_PRESHUTDOWN_INFO preshutdown{25000};
    require(ChangeServiceConfig2W(service.value, SERVICE_CONFIG_PRESHUTDOWN_INFO, &preshutdown) != FALSE);
    SERVICE_SID_INFO sidInfo{SERVICE_SID_TYPE_UNRESTRICTED};
    require(ChangeServiceConfig2W(service.value, SERVICE_CONFIG_SERVICE_SID_INFO, &sidInfo) != FALSE);
    wchar_t privileges[] = L"SeChangeNotifyPrivilege\0";
    SERVICE_REQUIRED_PRIVILEGES_INFOW required{privileges};
    require(ChangeServiceConfig2W(service.value, SERVICE_CONFIG_REQUIRED_PRIVILEGES_INFO, &required) != FALSE);
    PSECURITY_DESCRIPTOR descriptor = nullptr;
    require(ConvertStringSecurityDescriptorToSecurityDescriptorW(L"D:P(A;;GA;;;SY)(A;;GA;;;BA)", SDDL_REVISION_1, &descriptor, nullptr) != FALSE);
    BOOL secured = SetServiceObjectSecurity(service.value, DACL_SECURITY_INFORMATION, descriptor); DWORD error = GetLastError();
    LocalFree(descriptor); require(secured != FALSE, error);
    const auto sid = sidFor(name);
    createDirectory(root, acl(sid, false)); rootCreated = true;
    createDirectory(data, acl(sid, true)); dataCreated = true;
    for (const auto* child : {L"credentials", L"journal", L"logs", L"temp"}) createDirectory(data / child, acl(sid, true));
    auto payload = payloadPath(root);
    createDirectory(payload.parent_path(), acl(sid, false));
    HRSRC resource = FindResourceW(nullptr, MAKEINTRESOURCEW(101), RT_RCDATA); require(resource != nullptr);
    HGLOBAL loaded = LoadResource(nullptr, resource); require(loaded != nullptr);
    auto* bytes = static_cast<const unsigned char*>(LockResource(loaded)); DWORD size = SizeofResource(nullptr, resource);
    require(bytes && size && sha256(bytes, size) == payloadHash, ERROR_CRC);
    writeBytes(payload, bytes, size);
    require(fileHash(payload) == payloadHash, ERROR_CRC);
    require(CopyFileW(modulePath().c_str(), (root / L"host.exe").c_str(), TRUE) != FALSE);
    // CopyFile can retain source security; apply explicit protected file ACL afterwards.
    setAcl(root / L"host.exe", acl(sid, false)); setAcl(payload, acl(sid, false));
    auto record = marker(name);
    writeBytes(root / L".hms-install", record.data(), static_cast<DWORD>(record.size()));
    writeBytes(data / L".hms-install", record.data(), static_cast<DWORD>(record.size()));
  } catch (...) {
    DeleteService(service.value);
    // Only directories created by this not-yet-started installation are rollback-owned.
    if (rootCreated) { std::error_code ignored; fs::remove_all(root, ignored); }
    if (dataCreated) { std::error_code ignored; fs::remove_all(data, ignored); }
    throw;
  }
}
struct Installation { fs::path root; fs::path data; };
Installation ownInstallation(SC_HANDLE service, const std::wstring& name) {
  DWORD needed = 0;
  QueryServiceConfigW(service, nullptr, 0, &needed); require(GetLastError() == ERROR_INSUFFICIENT_BUFFER);
  std::vector<unsigned char> storage(needed);
  auto* config = reinterpret_cast<QUERY_SERVICE_CONFIGW*>(storage.data());
  require(QueryServiceConfigW(service, config, needed, &needed) != FALSE);
  int count = 0; LPWSTR* arguments = CommandLineToArgvW(config->lpBinaryPathName, &count);
  require(arguments != nullptr);
  bool valid = count == 4 && std::wstring(arguments[1]) == L"--service" && std::wstring(arguments[2]) == name;
  fs::path host = count > 0 ? arguments[0] : L"";
  fs::path data = count == 4 ? arguments[3] : L"";
  LocalFree(arguments);
  require(valid && host.filename() == L"host.exe", ERROR_INVALID_DATA);
  auto root = host.parent_path();
  managedRoot(root, FOLDERID_ProgramFiles); managedRoot(data, FOLDERID_ProgramData);
  noReparse(host); verifyMarker(root, name); verifyMarker(data, name);
  // A matching prefix alone is never authority to stop/delete another service.
  require(fileHash(host) == fileHash(modulePath()), ERROR_REVISION_MISMATCH);
  require(std::wstring(config->lpServiceStartName) == L"NT AUTHORITY\\LocalService", ERROR_INVALID_DATA);
  return {root, data};
}
void pairDevice(SC_HANDLE service, const std::wstring& name, const Installation& installed) {
  SERVICE_STATUS_PROCESS current{}; DWORD needed = 0;
  require(QueryServiceStatusEx(service, SC_STATUS_PROCESS_INFO, reinterpret_cast<LPBYTE>(&current), sizeof(current), &needed) != FALSE);
  require(current.dwCurrentState == SERVICE_STOPPED, ERROR_SERVICE_ALREADY_RUNNING);
  auto executable = payloadPath(installed.root);
  noReparse(executable); require(fileHash(executable) == payloadHash, ERROR_CRC);
  // Pair JSON is accepted only via a private inherited pipe; secrets never enter argv/environment.
  require(GetFileType(GetStdHandle(STD_INPUT_HANDLE)) == FILE_TYPE_PIPE, ERROR_INVALID_HANDLE);
  Handle input, output, error;
  for (auto item : {std::pair<DWORD, Handle*>{STD_INPUT_HANDLE, &input}, {STD_OUTPUT_HANDLE, &output}, {STD_ERROR_HANDLE, &error}}) {
    HANDLE duplicate = nullptr;
    require(DuplicateHandle(GetCurrentProcess(), GetStdHandle(item.first), GetCurrentProcess(), &duplicate, 0, TRUE, DUPLICATE_SAME_ACCESS) != FALSE);
    item.second->reset(duplicate);
  }
  Handle job(CreateJobObjectW(nullptr, nullptr)); require(job.value != nullptr);
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits{}; limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  require(SetInformationJobObject(job.value, JobObjectExtendedLimitInformation, &limits, sizeof(limits)) != FALSE);
  SIZE_T size = 0; InitializeProcThreadAttributeList(nullptr, 1, 0, &size);
  std::vector<unsigned char> storage(size); auto* attributes = reinterpret_cast<LPPROC_THREAD_ATTRIBUTE_LIST>(storage.data());
  require(InitializeProcThreadAttributeList(attributes, 1, 0, &size) != FALSE);
  struct DeleteAttributes { LPPROC_THREAD_ATTRIBUTE_LIST value; ~DeleteAttributes() { DeleteProcThreadAttributeList(value); } } cleanup{attributes};
  HANDLE handles[]{input.value, output.value, error.value};
  require(UpdateProcThreadAttribute(attributes, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, handles, sizeof(handles), nullptr, nullptr) != FALSE);
  STARTUPINFOEXW startup{}; startup.StartupInfo.cb = sizeof(startup); startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
  startup.StartupInfo.hStdInput = input.value; startup.StartupInfo.hStdOutput = output.value; startup.StartupInfo.hStdError = error.value; startup.lpAttributeList = attributes;
  dataDirectory = installed.data; auto environment = childEnvironment();
  auto command = quote(executable.wstring()) + L" --pair --data-dir " + quote(installed.data.wstring()) +
    (name.starts_with(L"XiangHaiDeskAgent-Test-") ? L" --test-mode" : L"");
  PROCESS_INFORMATION process{};
  require(CreateProcessW(executable.c_str(), command.data(), nullptr, nullptr, TRUE,
    CREATE_SUSPENDED | CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT,
    environment.data(), executable.parent_path().c_str(), &startup.StartupInfo, &process) != FALSE);
  Handle child(process.hProcess), thread(process.hThread);
  if (!AssignProcessToJobObject(job.value, child.value)) { DWORD code = GetLastError(); TerminateProcess(child.value, code); WaitForSingleObject(child.value, 5000); throw Failure{code}; }
  require(ResumeThread(thread.value) != static_cast<DWORD>(-1)); thread.reset(); input.reset(); output.reset(); error.reset();
  // TS takes the same exclusive journal lock as service startup, protecting a concurrent SCM start.
  require(WaitForSingleObject(child.value, 135000) == WAIT_OBJECT_0, ERROR_TIMEOUT);
  DWORD code = 0; require(GetExitCodeProcess(child.value, &code) != FALSE); require(code == 0, ERROR_PROCESS_ABORTED);
}
void noReparseTree(const fs::path& root) {
  noReparse(root);
  if (fs::exists(root)) for (const auto& entry : fs::recursive_directory_iterator(root)) noReparse(entry.path());
}
void uninstall(SC_HANDLE manager, ServiceHandle& service, const std::wstring& name, const Installation& installed) {
  require(!equalPath(modulePath(), installed.root / L"host.exe"), ERROR_BUSY); // use original distribution outside install
  stopService(service.value);
  noReparseTree(installed.root); noReparseTree(installed.data);
  // Fail before mutation if files in this executable-owned directory do not match its known layout.
  for (const auto& entry : fs::directory_iterator(installed.root))
    require(entry.path().filename() == L"host.exe" || entry.path().filename() == L".hms-install" ||
            entry.path() == payloadPath(installed.root).parent_path(), ERROR_DIR_NOT_EMPTY);
  for (const auto& entry : fs::directory_iterator(payloadPath(installed.root).parent_path()))
    require(entry.path().filename() == L"desk-agent.exe", ERROR_DIR_NOT_EMPTY);
  // Stop complete does not revoke cloud credentials. Remove only the local credential store.
  fs::remove_all(installed.data / L"credentials");
  fs::remove_all(installed.data / L"temp");
  const auto archivedAcl = acl(L"", false);
  setAcl(installed.data, archivedAcl);
  for (const auto& entry : fs::recursive_directory_iterator(installed.data)) setAcl(entry.path(), archivedAcl);
  require(DeleteService(service.value) != FALSE); service.close();
  ULONGLONG start = GetTickCount64();
  for (;;) {
    SC_HANDLE remaining = OpenServiceW(manager, name.c_str(), SERVICE_QUERY_STATUS);
    if (!remaining) { require(GetLastError() == ERROR_SERVICE_DOES_NOT_EXIST); break; }
    CloseServiceHandle(remaining);
    require(GetTickCount64() - start < 10000, ERROR_TIMEOUT); Sleep(100);
  }
  // ServiceMain reports STOPPED just before its process exits; allow image handles to close.
  start = GetTickCount64();
  for (;;) {
    std::error_code error; fs::remove_all(installed.root, error);
    if (!error && !fs::exists(installed.root)) break;
    require(GetTickCount64() - start < 10000, ERROR_TIMEOUT); Sleep(100);
  }
}
} // namespace
int wmain(int argc, wchar_t** argv) {
  try {
    require(argc >= 3, ERROR_BAD_ARGUMENTS);
    const std::wstring action = argv[1], name = argv[2]; validName(name);
    if (action == L"--service") {
      require(argc == 4, ERROR_BAD_ARGUMENTS);
      serviceName = name; dataDirectory = argv[3];
      SERVICE_TABLE_ENTRYW entries[]{{serviceName.data(), serviceMain}, {nullptr, nullptr}};
      require(StartServiceCtrlDispatcherW(entries) != FALSE); return 0;
    }
    if (action == L"install") {
      require(argc == 5, ERROR_BAD_ARGUMENTS); install(name, fs::path(fullPath(argv[3])), fs::path(fullPath(argv[4])));
    } else {
      require(argc == 3 && (action == L"start" || action == L"stop" || action == L"restart" || action == L"uninstall" || action == L"pair"), ERROR_BAD_ARGUMENTS);
      ServiceHandle manager(OpenSCManagerW(nullptr, nullptr, SC_MANAGER_CONNECT));
      ServiceHandle service(OpenServiceW(manager.value, name.c_str(), SERVICE_START | SERVICE_STOP | SERVICE_QUERY_STATUS | SERVICE_QUERY_CONFIG | DELETE));
      auto installed = ownInstallation(service.value, name);
      if (action == L"uninstall") uninstall(manager.value, service, name, installed);
      else if (action == L"pair") pairDevice(service.value, name, installed);
      else {
        if (action == L"stop" || action == L"restart") stopService(service.value);
        if (action == L"start" || action == L"restart") {
          require(StartServiceW(service.value, 0, nullptr) != FALSE); waitState(service.value, SERVICE_RUNNING);
        }
      }
    }
    std::cout << "HMS_SERVICE_OPERATION_OK\n"; return 0;
  } catch (const Failure& error) { std::cerr << "HMS_SERVICE_OPERATION_FAILED code=" << error.code << '\n'; return 1; }
    catch (...) { std::cerr << "HMS_SERVICE_OPERATION_FAILED\n"; return 1; }
}
