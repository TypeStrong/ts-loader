import { format, parse} from "date-formatter";

export function thisShouldNotError() {
    return format(new Date(), "dd-MM-yyyy");
}
