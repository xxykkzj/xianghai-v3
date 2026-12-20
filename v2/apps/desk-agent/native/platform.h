#pragma once
#ifndef UNICODE
#define UNICODE
#endif
#ifndef _UNICODE
#define _UNICODE
#endif
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <bcrypt.h>
#include <sddl.h>
#include <aclapi.h>
#include <shlobj.h>
#include <shellapi.h>
#include <algorithm>
#include <cstdio>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <stdexcept>
#include <string>
#include <vector>
namespace fs = std::filesystem;
struct Failure { DWORD code; };
inline void require(bool ok, DWORD code = 0) { if (!ok) throw Failure{code ? code : GetLastError()}; }
struct Handle {
  HANDLE value = nullptr;
  Handle() = default;
  explicit Handle(HANDLE h) : value(h) {}
  ~Handle() { reset(); }
  Handle(const Handle&) = delete;
  Handle& operator=(const Handle&) = delete;
  void reset(HANDLE h = nullptr) { if (value && value != INVALID_HANDLE_VALUE) CloseHandle(value); value = h; }
  HANDLE release() { HANDLE h = value; value = nullptr; return h; }
};
struct ServiceHandle {
  SC_HANDLE value = nullptr;
  explicit ServiceHandle(SC_HANDLE h) : value(h) { require(h != nullptr); }
  ~ServiceHandle() { if (value) CloseServiceHandle(value); }
  ServiceHandle(const ServiceHandle&) = delete;
  ServiceHandle& operator=(const ServiceHandle&) = delete;
  void close() { if (value) CloseServiceHandle(value); value = nullptr; }
};
inline std::wstring fullPath(const fs::path& path) {
  std::vector<wchar_t> buffer(32768);
  DWORD count = GetFullPathNameW(path.c_str(), static_cast<DWORD>(buffer.size()), buffer.data(), nullptr);
  require(count > 0 && count < buffer.size(), ERROR_INVALID_NAME);
  return fs::path(std::wstring(buffer.data(), count)).lexically_normal().wstring();
}
inline bool equalPath(const fs::path& a, const fs::path& b) {
  auto x = fullPath(a); auto y = fullPath(b);
  return CompareStringOrdinal(x.c_str(), -1, y.c_str(), -1, TRUE) == CSTR_EQUAL;
}
inline fs::path modulePath() {
  std::vector<wchar_t> buffer(32768);
  DWORD count = GetModuleFileNameW(nullptr, buffer.data(), static_cast<DWORD>(buffer.size()));
  require(count > 0 && count < buffer.size(), ERROR_INSUFFICIENT_BUFFER);
  return fs::path(std::wstring(buffer.data(), count));
}
inline std::vector<unsigned char> readFile(const fs::path& path) {
  std::ifstream file(path, std::ios::binary | std::ios::ate);
  require(file.good(), ERROR_FILE_NOT_FOUND);
  auto size = file.tellg();
  require(size > 0 && size <= 512LL * 1024 * 1024, ERROR_INVALID_DATA);
  std::vector<unsigned char> bytes(static_cast<size_t>(size));
  file.seekg(0); file.read(reinterpret_cast<char*>(bytes.data()), static_cast<std::streamsize>(bytes.size()));
  require(file.good(), ERROR_READ_FAULT);
  return bytes;
}
inline std::wstring sha256(const unsigned char* bytes, size_t size) {
  require(size <= MAXDWORD, ERROR_FILE_TOO_LARGE);
  BCRYPT_ALG_HANDLE algorithm = nullptr;
  require(BCryptOpenAlgorithmProvider(&algorithm, BCRYPT_SHA256_ALGORITHM, nullptr, 0) == 0, ERROR_INVALID_DATA);
  unsigned char digest[32]{};
  NTSTATUS status = BCryptHash(algorithm, nullptr, 0, const_cast<PUCHAR>(bytes), static_cast<ULONG>(size), digest, sizeof(digest));
  BCryptCloseAlgorithmProvider(algorithm, 0);
  require(status == 0, ERROR_INVALID_DATA);
  constexpr wchar_t hex[] = L"0123456789abcdef";
  std::wstring result;
  for (auto byte : digest) { result += hex[byte >> 4]; result += hex[byte & 15]; }
  return result;
}
inline std::wstring fileHash(const fs::path& path) { auto bytes = readFile(path); return sha256(bytes.data(), bytes.size()); }
// Correct quoting for CreateProcess/CommandLineToArgvW, including trailing backslashes.
inline std::wstring quote(const std::wstring& input) {
  std::wstring output = L"\"";
  size_t slashes = 0;
  for (wchar_t ch : input) {
    if (ch == L'\\') { ++slashes; continue; }
    output.append(ch == L'"' ? slashes * 2 + 1 : slashes, L'\\');
    slashes = 0; output += ch;
  }
  output.append(slashes * 2, L'\\'); output += L'"'; return output;
}
inline void noReparse(const fs::path& path) {
  fs::path cursor = path;
  while (!cursor.empty()) {
    DWORD attr = GetFileAttributesW(cursor.c_str());
    if (attr != INVALID_FILE_ATTRIBUTES) require(!(attr & FILE_ATTRIBUTE_REPARSE_POINT), ERROR_REPARSE_TAG_INVALID);
    auto parent = cursor.parent_path();
    if (parent == cursor) break;
    cursor = parent;
  }
}
