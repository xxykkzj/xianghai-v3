// Build-time only. Implements the documented Node SEA PE resource + fuse format.
#include "platform.h"
int wmain(int argc, wchar_t** argv) {
  try {
    require(argc == 3, ERROR_BAD_ARGUMENTS);
    const fs::path executable = argv[1];
    const auto blob = readFile(argv[2]);
    auto bytes = readFile(executable);
    require(bytes.size() > sizeof(IMAGE_DOS_HEADER), ERROR_BAD_EXE_FORMAT);
    const auto* dos = reinterpret_cast<const IMAGE_DOS_HEADER*>(bytes.data());
    require(dos->e_magic == IMAGE_DOS_SIGNATURE && dos->e_lfanew > 0, ERROR_BAD_EXE_FORMAT);
    size_t offset = static_cast<size_t>(dos->e_lfanew);
    require(offset + sizeof(IMAGE_NT_HEADERS64) <= bytes.size(), ERROR_BAD_EXE_FORMAT);
    const auto* pe = reinterpret_cast<const IMAGE_NT_HEADERS64*>(bytes.data() + offset);
    require(pe->Signature == IMAGE_NT_SIGNATURE && pe->FileHeader.Machine == IMAGE_FILE_MACHINE_AMD64 &&
      pe->OptionalHeader.Magic == IMAGE_NT_OPTIONAL_HDR64_MAGIC, ERROR_BAD_EXE_FORMAT);
    // Authenticode is invalidated by resource mutation; the final distribution must be signed afterwards.
    require(pe->OptionalHeader.DataDirectory[IMAGE_DIRECTORY_ENTRY_SECURITY].Size == 0, ERROR_INVALID_DATA);
    const std::string fuse = "NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2:0";
    auto found = std::search(bytes.begin(), bytes.end(), fuse.begin(), fuse.end());
    require(found != bytes.end(), ERROR_INVALID_DATA);
    require(std::search(found + static_cast<ptrdiff_t>(fuse.size()), bytes.end(), fuse.begin(), fuse.end()) == bytes.end(), ERROR_INVALID_DATA);
    // Refuse already injected input, rather than replacing a prior bundle.
    HMODULE module = LoadLibraryExW(executable.c_str(), nullptr, LOAD_LIBRARY_AS_DATAFILE | LOAD_LIBRARY_AS_IMAGE_RESOURCE);
    require(module != nullptr);
    bool exists = FindResourceW(module, L"NODE_SEA_BLOB", RT_RCDATA) != nullptr;
    FreeLibrary(module); require(!exists, ERROR_ALREADY_EXISTS);
    HANDLE update = BeginUpdateResourceW(executable.c_str(), FALSE); require(update != nullptr);
    if (!UpdateResourceW(update, RT_RCDATA, L"NODE_SEA_BLOB", MAKELANGID(LANG_NEUTRAL, SUBLANG_NEUTRAL),
                         const_cast<unsigned char*>(blob.data()), static_cast<DWORD>(blob.size()))) {
      DWORD error = GetLastError(); EndUpdateResourceW(update, TRUE); throw Failure{error};
    }
    require(EndUpdateResourceW(update, FALSE) != FALSE);
    // Resource update can move bytes; locate the fuse again in the resulting PE.
    bytes = readFile(executable);
    found = std::search(bytes.begin(), bytes.end(), fuse.begin(), fuse.end());
    require(found != bytes.end(), ERROR_INVALID_DATA);
    require(std::search(found + static_cast<ptrdiff_t>(fuse.size()), bytes.end(), fuse.begin(), fuse.end()) == bytes.end(), ERROR_INVALID_DATA);
    found[static_cast<ptrdiff_t>(fuse.size() - 1)] = '1';
    std::ofstream output(executable, std::ios::binary | std::ios::trunc);
    output.write(reinterpret_cast<const char*>(bytes.data()), static_cast<std::streamsize>(bytes.size()));
    require(output.good(), ERROR_WRITE_FAULT); output.close();
    module = LoadLibraryExW(executable.c_str(), nullptr, LOAD_LIBRARY_AS_DATAFILE | LOAD_LIBRARY_AS_IMAGE_RESOURCE);
    require(module != nullptr);
    HRSRC resource = FindResourceW(module, L"NODE_SEA_BLOB", RT_RCDATA);
    HGLOBAL loaded = resource ? LoadResource(module, resource) : nullptr;
    const auto* actual = loaded ? static_cast<const unsigned char*>(LockResource(loaded)) : nullptr;
    bool valid = actual && SizeofResource(module, resource) == blob.size() &&
                 sha256(actual, blob.size()) == sha256(blob.data(), blob.size());
    FreeLibrary(module); require(valid, ERROR_INVALID_DATA);
    return 0;
  } catch (const Failure& error) { std::cerr << "SEA_INJECTION_FAILED code=" << error.code << '\n'; return 1; }
    catch (...) { std::cerr << "SEA_INJECTION_FAILED\n"; return 1; }
}
