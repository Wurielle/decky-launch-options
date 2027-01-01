// Test-only steamclient.so. Each helper starts with a fresh in-memory store.
#include <stdbool.h>
#include <stdint.h>
#include <string.h>

static const char key[] = "Software/Valve/Steam/apps/7/LaunchOptions";
static char value[4096] = "live";
static bool removed, dirty;

static const char *get(void *self, int store, const char *path, const char *fallback) {
    if (store != 3 || dirty) return NULL;
    if (removed || strcmp(path, key)) return fallback;
    return strcmp(value, "mismatch") ? value : "unexpected";
}

static bool set(void *self, int store, const char *path, const char *next) {
    if (store != 3 || strcmp(path, key) || strlen(next) >= sizeof value) return false;
    strcpy(value, next);
    dirty = true;
    return true;
}

static bool remove_key(void *self, int store, const char *path) {
    removed = dirty && store == 3 && !strcmp(path, key) && !value[0];
    return removed;
}

static bool flush(void *self, bool force) {
    if (force || !dirty || (!value[0] && !removed) || !strcmp(value, "fail")) return false;
    dirty = false;
    return true;
}

// Place the type_info pointer immediately before each simulated C++ vtable.
#define OBJECT(id, type, ...) \
    static void *id##_info[] = { NULL, type }; \
    static void *id##_table[] = { id##_info, __VA_ARGS__ }; \
    static void **id = id##_table + 1

OBJECT(config, "21IClientConfigStoreMap",
       [1+5] = get, [1+13] = set, [1+16] = remove_key, [1+18] = flush);

static bool signed_in(void *self) { return true; }
static uint64_t steam_id(void *self) { return 0x011000010000002aULL; }
OBJECT(account, "14CSteamUserV023", [1+1] = signed_in, [1+2] = steam_id);

static int create_pipe(void *self) { return 11; }
static bool release_pipe(void *self, int pipe) { return pipe == 11; }
static int connect_user(void *self, int pipe) { return pipe == 11 ? 22 : 0; }
static void release_user(void *self, int pipe, int user) {}
static void *get_user(void *self, int user, int pipe, const char *version) {
    return user == 22 && pipe == 11 && !strcmp(version, "SteamUser023") ? &account : NULL;
}
static void *get_store(void *self, int user, int pipe) {
    return user == 22 && pipe == 11 ? &config : NULL;
}
OBJECT(api, "22CAdapterSteamClient020",
       [1+0] = create_pipe, [1+1] = release_pipe, [1+2] = connect_user,
       [1+4] = release_user, [1+5] = get_user);
OBJECT(engine, "12CSteamClient", [1+44] = get_store);

void *CreateInterface(const char *version, int *status) {
    if (!strcmp(version, "SteamClient020")) return &api;
    if (!strcmp(version, "CLIENTENGINE_INTERFACE_VERSION005")) return &engine;
    return NULL;
}
