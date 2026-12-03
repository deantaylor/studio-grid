// macOS USB transport for the Clavia Nord Modular G2 editor interface.
#include <CoreFoundation/CoreFoundation.h>
#include <IOKit/IOCFPlugIn.h>
#include <IOKit/IOKitLib.h>
#include <IOKit/usb/IOUSBLib.h>
#include <stdio.h>
#include <string.h>
#include <stdint.h>
#include <stdlib.h>
#include <stdbool.h>

#define MAX_TRANSFER 32768

typedef struct {
    IOUSBInterfaceInterface500 **interface;
    UInt8 interruptIn, bulkIn, bulkOut;
} Device;

static io_iterator_t matching_interfaces(void) {
    CFMutableDictionaryRef match = IOServiceMatching("IOUSBHostInterface");
    if (!match) return IO_OBJECT_NULL;
    int vendor = 0x0ffc, product = 2, interface = 0;
    CFNumberRef vid = CFNumberCreate(NULL, kCFNumberIntType, &vendor);
    CFNumberRef pid = CFNumberCreate(NULL, kCFNumberIntType, &product);
    CFNumberRef iface = CFNumberCreate(NULL, kCFNumberIntType, &interface);
    const void *keys[] = { CFSTR("idVendor"), CFSTR("idProduct"), CFSTR("bInterfaceNumber") };
    const void *values[] = { vid, pid, iface };
    CFDictionaryRef properties = CFDictionaryCreate(NULL, keys, values, 3,
        &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
    CFDictionarySetValue(match, CFSTR(kIOPropertyMatchKey), properties);
    CFRelease(properties);
    CFRelease(vid);
    CFRelease(pid);
    CFRelease(iface);
    io_iterator_t iterator = IO_OBJECT_NULL;
    IOServiceGetMatchingServices(kIOMainPortDefault, match, &iterator);
    return iterator;
}

static IOReturn open_interface(io_service_t service, Device *device) {
    IOCFPlugInInterface **plugin = NULL;
    SInt32 score;
    IOReturn status = IOCreatePlugInInterfaceForService(service, kIOUSBInterfaceUserClientTypeID,
        kIOCFPlugInInterfaceID, &plugin, &score);
    if (status != kIOReturnSuccess) return status;
    if (!plugin) return kIOReturnUnsupported;
    HRESULT query = (*plugin)->QueryInterface(plugin, CFUUIDGetUUIDBytes(kIOUSBInterfaceInterfaceID500),
        (LPVOID *)&device->interface);
    IODestroyPlugInInterface(plugin);
    if (query || !device->interface) return kIOReturnUnsupported;
    // USBInterfaceOpen is exclusive and never takes ownership from another editor.
    status = (*device->interface)->USBInterfaceOpen(device->interface);
    if (status != kIOReturnSuccess) return status;
    UInt8 count = 0;
    status = (*device->interface)->GetNumEndpoints(device->interface, &count);
    if (status != kIOReturnSuccess) return status;

    for (UInt8 pipe = 1; pipe <= count; pipe++) {
        UInt8 direction, number, type, interval;
        UInt16 maxSize;
        status = (*device->interface)->GetPipeProperties(device->interface, pipe,
            &direction, &number, &type, &maxSize, &interval);
        if (status != kIOReturnSuccess) return status;
        if (direction == kUSBIn && number == 1 && type == kUSBInterrupt) device->interruptIn = pipe;
        if (direction == kUSBIn && number == 2 && type == kUSBBulk) device->bulkIn = pipe;
        if (direction == kUSBOut && number == 3 && type == kUSBBulk) device->bulkOut = pipe;
    }
    return device->interruptIn && device->bulkIn && device->bulkOut ? kIOReturnSuccess : kIOReturnUnsupported;
}

static int hex_digit(char c) {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return c - 'a' + 10;
    return -1;
}

typedef struct {
    UInt8 data[16];
    bool pending;
    IOReturn status;
    UInt32 size;
} InterruptRead;

static void interrupt_complete(void *context, IOReturn status, void *count) {
    InterruptRead *read = context;
    read->status = status;
    read->size = (UInt32)(uintptr_t)count;
    read->pending = false;
}

static void run(Device *device) {
    char line[2 * MAX_TRANSFER + 4];
    UInt8 data[MAX_TRANSFER];
    InterruptRead interrupt = {0};
    CFRunLoopSourceRef source;
    IOReturn result = (*device->interface)->CreateInterfaceAsyncEventSource(device->interface, &source);
    if (result != kIOReturnSuccess) {
        printf("error %08x\n", (unsigned)result);
        return;
    }
    CFRunLoopAddSource(CFRunLoopGetCurrent(), source, kCFRunLoopDefaultMode);
    puts("ready");
    while (fgets(line, sizeof(line), stdin)) {
        size_t length = strcspn(line, "\r\n");
        line[length] = '\0';
        IOReturn status;
        if (line[0] == 'w' && length > 2 && (length - 2) % 2 == 0 && line[1] == ' ') {
            UInt32 size = (UInt32)((length - 2) / 2);
            UInt32 i = 0;
            for (; i < size; i++) {
                int high = hex_digit(line[2 + i * 2]), low = hex_digit(line[3 + i * 2]);
                if (high < 0 || low < 0) break;
                data[i] = (UInt8)((high << 4) | low);
            }
            status = i == size
                ? (*device->interface)->WritePipeTO(device->interface, device->bulkOut, data, size, 300, 500)
                : kIOReturnBadArgument;
        } else if (length == 1 && (line[0] == 'i' || line[0] == 'p')) {
            // An idle poll leaves the interrupt read outstanding for the next command.
            if (!interrupt.pending) {
                interrupt.status = (*device->interface)->ReadPipeAsync(device->interface, device->interruptIn,
                    interrupt.data, sizeof(interrupt.data), interrupt_complete, &interrupt);
                interrupt.pending = interrupt.status == kIOReturnSuccess;
            }
            if (interrupt.pending) CFRunLoopRunInMode(kCFRunLoopDefaultMode, line[0] == 'p' ? 0.001 : 3.0, true);
            if (interrupt.pending && line[0] == 'p') {
                puts("ok");
                continue;
            }
            status = interrupt.pending ? kIOReturnTimeout : interrupt.status;
            if (status == kIOReturnSuccess) {
                fputs("ok ", stdout);
                for (UInt32 i = 0; i < interrupt.size; i++) printf("%02x", interrupt.data[i]);
                putchar('\n');
                continue;
            }
        } else if (length > 2 && line[0] == 'b' && line[1] == ' ') {
            char *end = NULL;
            unsigned long requested = strtoul(line + 2, &end, 10);
            if (!requested || requested > MAX_TRANSFER || (end && *end)) {
                puts("error input");
                continue;
            }
            UInt32 size = (UInt32)requested;
            status = (*device->interface)->ReadPipeTO(device->interface, device->bulkIn, data, &size, 400, 500);
            if (status == kIOReturnSuccess) {
                fputs("ok ", stdout);
                for (UInt32 i = 0; i < size; i++) printf("%02x", data[i]);
                putchar('\n');
                continue;
            }
        } else {
            status = kIOReturnBadArgument;
        }
        if (status == kIOReturnSuccess) puts("ok");
        else printf("error %08x\n", (unsigned)status);
    }
    if (interrupt.pending) (*device->interface)->AbortPipe(device->interface, device->interruptIn);
    CFRunLoopRemoveSource(CFRunLoopGetCurrent(), source, kCFRunLoopDefaultMode);
    CFRelease(source);
}

int main(void) {
    setvbuf(stdout, NULL, _IOLBF, 0);
    io_iterator_t iterator = matching_interfaces();
    io_service_t service = iterator ? IOIteratorNext(iterator) : IO_OBJECT_NULL;
    io_service_t second = service ? IOIteratorNext(iterator) : IO_OBJECT_NULL;
    if (iterator) IOObjectRelease(iterator);
    if (!service || second) {
        if (service) IOObjectRelease(service);
        if (second) IOObjectRelease(second);
        puts(second ? "error multiple" : "error missing");
        return 1;
    }

    Device device = {0};
    IOReturn status = open_interface(service, &device);
    IOObjectRelease(service);
    if (status == kIOReturnSuccess) {
        run(&device);
        (*device.interface)->USBInterfaceClose(device.interface);
    } else {
        printf("error %08x\n", (unsigned)status);
    }
    if (device.interface) (*device.interface)->Release(device.interface);
    return status == kIOReturnSuccess ? 0 : 1;
}
