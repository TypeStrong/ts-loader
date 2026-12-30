export function greet(name: string, punctuation?: string): string {
    return 'hi ' + name + (punctuation ?? '');
}
