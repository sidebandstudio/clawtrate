// Windows calls us with the current setting on registration, then when it changes.
// The app keeps stdin open for our lifetime. Only the two-byte status lines go back.
#define WIN32_LEAN_AND_MEAN
#define INITGUID
#include <windows.h>
#include <powrprof.h>
#include <powersetting.h>

// The desktop entry point in ntdll. The SDK declares it only in the driver headers.
NTSYSAPI LONG NTAPI RtlGetVersion(PRTL_OSVERSIONINFOW version);

#ifndef NTDDI_WIN11_GE
// Allow packaging with an earlier SDK. These names first appear in winnt.h in 26100.
DEFINE_GUID(GUID_ENERGY_SAVER_STATUS, 0x550e8400, 0xe29b, 0x41d4,
            0xa7, 0x16, 0x44, 0x66, 0x55, 0x44, 0x00, 0x00);
enum { ENERGY_SAVER_OFF, ENERGY_SAVER_STANDARD, ENERGY_SAVER_HIGH_SAVINGS };
#endif

// Energy Saver notifications start in Windows 11 build 26100. Earlier builds report Battery Saver.
static LPCGUID saverSetting(DWORD build) {
    return build >= 26100 ? &GUID_ENERGY_SAVER_STATUS : &GUID_POWER_SAVING_STATUS;
}

// A NULL update repeats the last valid notification. Keep the value and the write under
// one lock so a heartbeat can never send an old state after a newer notification.
static void report(const int *update) {
    static SRWLOCK lock = SRWLOCK_INIT;
    static int current = -1;
    DWORD written;
    AcquireSRWLockExclusive(&lock);
    if (!update || *update != current) {
        if (update) current = *update;
        if (current >= 0 && (!WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), current ? "1\n" : "0\n",
                                       2, &written, NULL) || written != 2))
            current = -1;
    }
    ReleaseSRWLockExclusive(&lock);
}

static ULONG CALLBACK changed(void *context, ULONG type, void *data) {
    const POWERBROADCAST_SETTING *setting = data;
    DWORD value;
    int active;
    (void)context;
    if (type != PBT_POWERSETTINGCHANGE || !setting || setting->DataLength != sizeof(value))
        return ERROR_SUCCESS;

    memcpy(&value, setting->Data, sizeof(value));
    if (IsEqualGUID(&setting->PowerSetting, &GUID_ENERGY_SAVER_STATUS)) {
        if (value > ENERGY_SAVER_HIGH_SAVINGS) return ERROR_SUCCESS;
        active = value == ENERGY_SAVER_STANDARD || value == ENERGY_SAVER_HIGH_SAVINGS;
    } else if (IsEqualGUID(&setting->PowerSetting, &GUID_POWER_SAVING_STATUS)) {
        if (value > 1) return ERROR_SUCCESS;
        active = value == 1;
    } else {
        return ERROR_SUCCESS;
    }

    report(&active);
    return ERROR_SUCCESS;
}

// A blocking pipe read also ends when the app exits without a chance to clean up.
static DWORD WINAPI readUntilEof(void *input) {
    DWORD count;
    char ignored;
    while (ReadFile(input, &ignored, 1, &count, NULL) && count) {}
    return 0;
}

static int waitForParent(HANDLE input, DWORD interval) {
    HANDLE reader = CreateThread(NULL, 0, readUntilEof, input, 0, NULL);
    DWORD result;
    if (!reader) return 1;
    do {
        result = WaitForSingleObject(reader, interval);
        if (result == WAIT_TIMEOUT) report(NULL);
    } while (result == WAIT_TIMEOUT);
    CloseHandle(reader);
    return result == WAIT_OBJECT_0 ? 0 : 1;
}

int main(void) {
    HANDLE input = GetStdHandle(STD_INPUT_HANDLE);
    RTL_OSVERSIONINFOW version = {0};
    DEVICE_NOTIFY_SUBSCRIBE_PARAMETERS recipient = {changed, NULL};
    HPOWERNOTIFY registration;
    int result;
    if (GetFileType(input) != FILE_TYPE_PIPE) return 1;

    version.dwOSVersionInfoSize = sizeof(version);
    if (RtlGetVersion(&version) != 0) return 1;
    if (PowerSettingRegisterNotification(saverSetting(version.dwBuildNumber), DEVICE_NOTIFY_CALLBACK,
                                         &recipient, &registration) != ERROR_SUCCESS)
        return 1;

    result = waitForParent(input, 60000);
    PowerSettingUnregisterNotification(registration);
    return result;
}
